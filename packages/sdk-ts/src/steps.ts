// SPDX-License-Identifier: Apache-2.0
// Function-style steps (#228, ADR-009 Proposed): `step(name, fn, options)` returns an ordinary async function, and the
// current run is found through Node's AsyncLocalStorage instead of a threaded `ctx`. Every call goes through
// `ctx.step`, so ADR-004 step semantics are exactly those of today's API.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Json, StepContext } from "@ottie-ai/journal";
import { markInternal } from "./location.js";
import type { FlowContext, FlowStepOptions, Widen } from "./workflow.js";

markInternal(import.meta.url);

/** A flow-only call (a step, `flowContext()`) was made outside a running workflow. */
export class NotInWorkflowError extends Error {
  constructor(readonly what: string) {
    super(
      `${what} was called outside a running workflow. Call it from a workflow's function (run with ` +
        "`createLocalRuntime().run(flow, input, { runId })` or `ottie run`), or test its logic as a plain function.",
    );
    this.name = "NotInWorkflowError";
  }
}

interface RunState {
  readonly ctx: FlowContext;
  /** Step names already used in this attempt, for a clearer error than the journal's duplicate-name check. */
  readonly names: Set<string>;
}

/**
 * One store per process, shared by every copy of the SDK that is loaded (say the CLI's and a flow file's own), so a
 * step from one copy still finds a run started by another.
 */
function shared<T>(name: string): AsyncLocalStorage<T> {
  const key = Symbol.for(`@ottie-ai/sdk:${name}`);
  const slot = globalThis as unknown as Record<symbol, AsyncLocalStorage<T> | undefined>;
  return (slot[key] ??= new AsyncLocalStorage<T>());
}

const currentRun = shared<RunState>("current-run");
const currentStep = shared<StepContext>("current-step");

/** @internal Runs `fn` as the body of the run `ctx` belongs to: steps and `web.open` inside it find this run. */
export function enterRun<T>(ctx: FlowContext, fn: () => T): T {
  return currentRun.run({ ctx, names: new Set() }, fn);
}

/** @internal The running workflow's context, or `undefined` outside one. */
export function activeFlowContext(): FlowContext | undefined {
  return currentRun.getStore()?.ctx;
}

/**
 * The running workflow's context: its `runId`, `ai`, `callFlow` and the rest of today's `ctx`. Most flows never need
 * it; it is the escape hatch while the function-style API grows. Throws `NotInWorkflowError` outside a run.
 */
export function flowContext(): FlowContext {
  const ctx = activeFlowContext();
  if (!ctx) throw new NotInWorkflowError("flowContext()");
  return ctx;
}

/**
 * The running step's journal context (its `idempotencyKey`), for code inside a step body. Throws outside a step.
 */
export function stepContext(): StepContext {
  const step = currentStep.getStore();
  if (!step) throw new Error("stepContext() was called outside a running step");
  return step;
}

/** Options for `step()`: today's `ctx.step` options, where each function also receives the step's arguments. */
export interface StepFunctionOptions<A extends readonly unknown[], T> {
  /** The step only reads: it may run again after an interruption. */
  readonly readOnly?: boolean;
  /** Pause for a person if the step is interrupted, even when a check or key exists. Use for payments. */
  readonly retry?: "never";
  /** The target deduplicates on this key, so the step may run again. A function receives the step's arguments. */
  readonly idempotencyKey?: string | ((...args: A) => string);
  /** Read-only probe run before a retry: a value means "already done, with this result"; undefined means "run it". */
  readonly check?: (...args: A) => T | undefined | Promise<T | undefined>;
  /** What must be true after the step; if false, the step fails and is not journaled as done. */
  readonly postCondition?: (result: T, ...args: A) => boolean | Promise<boolean>;
  /**
   * Tells repeated calls of this step in one run apart: the call is journaled as `<name>:<key>`. Needed when a step
   * runs more than once in a run (in a loop, say); the key must be the same on every resume, e.g. an invoice number.
   */
  readonly key?: (...args: A) => string;
}

/** A durable step: call it like the function it wraps, from inside a running workflow. */
export type Step<A extends readonly unknown[], T> = ((...args: A) => Promise<T>) & {
  /** The step's journal name. */
  readonly stepName: string;
};

/**
 * Defines a durable step as an ordinary async function. Each call is one journaled step (ADR-004): its result is
 * recorded, and on resume a completed call returns the recorded result without running. State-changing steps should
 * declare `check`, `idempotencyKey` or `retry: "never"`; without them an interrupted call pauses the run.
 *
 * The arguments are not journaled: on resume, a completed call returns its recorded result whatever it is passed.
 *
 * @example
 * const submit = step("submit-invoice", async (page: WebPage, invoice: string) => { … }, {
 *   check: (_page, invoice) => findSubmission(invoice),
 * });
 */
export function step<A extends readonly unknown[], T extends Json>(
  name: string,
  fn: (...args: A) => T | Promise<T>,
  options: StepFunctionOptions<A, NoInfer<Widen<T>>> = {},
): Step<A, Widen<T>> {
  if (typeof name !== "string" || name.length === 0) throw new Error("a step needs a name");
  if (name.startsWith("$")) throw new Error(`step names starting with "$" are reserved ("${name}")`);
  if (typeof fn !== "function") throw new Error(`step "${name}" needs a function`);
  const { readOnly, retry, idempotencyKey, check, postCondition, key } = options;

  const call = (...args: A): Promise<Widen<T>> => {
    const run = currentRun.getStore();
    if (!run) return Promise.reject(new NotInWorkflowError(`step "${name}"`));
    const journalName = key ? `${name}:${key(...args)}` : name;
    if (run.names.has(journalName)) {
      return Promise.reject(
        new Error(
          `step "${journalName}" was called twice in one run. Give it a key that tells the calls apart, e.g. ` +
            `step("${name}", fn, { key: (invoice) => invoice.id })`,
        ),
      );
    }
    run.names.add(journalName);
    const stepOptions: FlowStepOptions<Widen<T>> = {
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(retry !== undefined ? { retry } : {}),
      ...(idempotencyKey !== undefined
        ? { idempotencyKey: typeof idempotencyKey === "function" ? idempotencyKey(...args) : idempotencyKey }
        : {}),
      ...(check ? { check: () => check(...args) } : {}),
      ...(postCondition ? { postCondition: (result: Widen<T>) => postCondition(result, ...args) } : {}),
    };
    // `ctx.step` is generic over the body's result; this call's result type is already fixed to `Widen<T>`.
    const durable = run.ctx.step as (
      name: string,
      body: (journal: StepContext) => T | Promise<T>,
      options: FlowStepOptions<Widen<T>>,
    ) => Promise<Widen<T>>;
    return durable(journalName, (journal) => currentStep.run(journal, () => fn(...args)), stepOptions);
  };
  return Object.defineProperty(call, "stepName", { value: name, enumerable: true }) as Step<A, Widen<T>>;
}
