// SPDX-License-Identifier: Apache-2.0
// `workflow()`: the public way to write an Ottie flow (CAP-01, ADR-004).

import { z } from "@ottie-ai/protocol";
import type { MouseButton, KeyModifier, Rect, SecretRef, TargetDescriptor, TextOrSecret } from "@ottie-ai/protocol";
import type { Json, StepContext } from "@ottie-ai/journal";
import type { Locator, LocatorOptions } from "./locator.js";
import type { FlowAi } from "./ai.js";

export type { Json, StepContext };

/** Widens literal types (`42` to `number`, `true` to `boolean`), so a step's result has the type people expect. */
export type Widen<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends readonly (infer U)[]
        ? Widen<U>[]
        : T extends object
          ? { -readonly [K in keyof T]: Widen<T[K]> }
          : T;

/** Options for `ctx.step` (ADR-004 §2.4). */
export interface FlowStepOptions<T> {
  /** The step only reads: it may run again after an interruption. */
  readonly readOnly?: boolean;
  /** Passed to the body as `step.idempotencyKey`; the target deduplicates, so the step may run again. */
  readonly idempotencyKey?: string;
  /** Pause for a person if the step is interrupted, even when a check or key exists. Use for payments. */
  readonly retry?: "never";
  /** Read-only probe run before a retry: a value means "already done, with this result"; undefined means "run it". */
  readonly check?: () => T | undefined | Promise<T | undefined>;
  /**
   * What must be true after the step. Checked right after the body; if it is false the step fails and is NOT
   * journaled as done, so on resume it is treated as interrupted (and an unprotected step pauses for a person).
   */
  readonly postCondition?: (result: T) => boolean | Promise<boolean>;
}

/** Options for `screenshot()` on a page or app (PH1-T07). */
export interface TargetScreenshotOptions {
  /** Only this region of the target, in its coordinates (CSS pixels for a page, points for a window). */
  readonly region?: Rect;
  /** Regions to paint over: rectangles in the target's coordinates, or elements (by their locator's bounds). */
  readonly mask?: readonly (Rect | Locator)[];
}

/** Options for `clickAt()` (PH1-T07). */
export interface ClickAtOptions {
  readonly button?: MouseButton;
  readonly clickCount?: 1 | 2 | 3;
  readonly modifiers?: readonly KeyModifier[];
}

/**
 * Screenshots and actions at a point, for UIs with no usable accessibility tree (CAP-08, PH1-T07). Coordinates are
 * from the target's top-left corner: CSS pixels for a page, points for a window. Prefer locators wherever they work.
 */
export interface CoordinateApi {
  /**
   * A PNG of the target, or of `region` of it. Fields a secret was typed into are always hidden; `mask` hides more.
   * Refused when a secret was typed into a target whose driver cannot hide it.
   */
  screenshot(options?: TargetScreenshotOptions): Promise<Uint8Array>;
  /** Clicks at a point. On the desktop this is physical input: the driver must be created with `headed: true`. */
  clickAt(x: number, y: number, options?: ClickAtOptions): Promise<void>;
  /** Clicks at a point to focus what is there, then types `text` (a secret is resolved by the driver). */
  typeAt(x: number, y: number, text: TextOrSecret): Promise<void>;
}

/** A page opened by `web.open` (or `ctx.web.open`) in a run. It closes when the run ends. */
export interface WebPage extends CoordinateApi {
  readonly target: TargetDescriptor;
  locator(selector: string, options?: LocatorOptions): Locator;
  goto(url: string): Promise<void>;
  close(): Promise<void>;
  /**
   * The raw Playwright `Page` behind this target, for existing Playwright code (PH1-T33). Use it inside a step,
   * so the step is journaled and replays on resume. Secrets still go through `locator(...).fill(secret(...))`:
   * the raw page never sees them. Example: `const pw = page.playwright<import("playwright").Page>()`.
   * Throws if the web driver is not Playwright.
   */
  playwright<P = unknown>(): P;
}

/** An app launched by `desktop.launch` (or `ctx.desktop.launch`) in a run. Ottie only acts on apps it launched; it closes when the run ends. */
export interface DesktopApp extends CoordinateApi {
  readonly target: TargetDescriptor;
  locator(selector: string, options?: LocatorOptions): Locator;
  close(): Promise<void>;
}

export interface LaunchOptions {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  /**
   * The desktop driver to launch this app with, by id (default: the runtime's desktop driver, agent-desktop).
   * For example `"provider-java"` drives a Java Swing app through the Ottie Java agent.
   */
  readonly driverId?: string;
  /**
   * Options only that driver understands, passed to its `launchApp`: for `provider-java`, `javaHome`, `jvmArgs`,
   * `mainClass` and `classPath`.
   */
  readonly driverOptions?: Readonly<Record<string, unknown>>;
}

/** What a flow's `run` function receives. */
export interface FlowContext {
  /** The id of this run; the same on every resume. */
  readonly runId: string;
  /**
   * A durable step: its result is journaled, and on resume it returns the journaled result without running.
   * State-changing steps should declare `check`, `idempotencyKey` or `retry: "never"` (ADR-004); without them an
   * interrupted step pauses the run instead of repeating.
   */
  step<T extends Json>(
    name: string,
    body: (step: StepContext) => T | Promise<T>,
    options?: FlowStepOptions<NoInfer<Widen<T>>>,
  ): Promise<Widen<T>>;
  /**
   * Runs `flow` as a child run and returns its result (PH1-T37). The child is its own run, with its own journal
   * and history, under the id `<this run id>/<name>`, and its trigger is `{ kind: "flow", id: <this run id> }`.
   * The call is a step of this run: once the child has completed, a resume returns its journaled result and never
   * runs it again; if this run was interrupted while the child ran, the same child resumes. A failed child fails
   * this step (`ChildRunFailedError`); a paused child pauses this run until the child's pause is resolved with
   * `runtime.resolvePause`, which also releases this run.
   */
  callFlow<I extends z.ZodType, O extends Json>(name: string, flow: Workflow<I, O>, input: z.input<I>): Promise<O>;
  readonly web: {
    /** Opens a page in the web driver (Playwright by default). */
    open(url: string): Promise<WebPage>;
  };
  readonly desktop: {
    /** Launches an app in the desktop driver (agent-desktop by default), never attaching to one already open. */
    launch(app: string, options?: LaunchOptions): Promise<DesktopApp>;
  };
  readonly secrets: {
    /** An opaque reference to a named secret; only the driver sees the value, when it types it. */
    ref(name: string): SecretRef;
  };
  /**
   * AI steps (PH1-T17): `extract` and `classify`, each a journaled step making one model call through the project's
   * `llm` provider, counted in the run's `model_calls` and limited by its budget.
   */
  readonly ai: FlowAi;
}

/** A flow, created by `workflow()`. Run it with `createRuntime(...).run(flow, input, { runId })`. */
export interface Workflow<I extends z.ZodType = z.ZodType, O extends Json = Json> {
  readonly id: string;
  /** Recorded on every run (ADR-007 §2.4). Defaults to `0.0.0`. */
  readonly version: string;
  readonly description?: string;
  readonly input: I;
  readonly run: (ctx: FlowContext, input: z.output<I>) => Promise<O>;
}

export interface WorkflowDefinition<I extends z.ZodType, O extends Json> {
  /** Stable id, lowercase and dotted, e.g. `finance.reconcile-invoice`. */
  readonly id: string;
  /** The flow's version, recorded on every run so reports can compare versions (default `0.0.0`). */
  readonly version?: string;
  readonly description?: string;
  /** Zod schema for the input; it is validated before the run starts. */
  readonly input: I;
  readonly run: (ctx: FlowContext, input: z.output<I>) => Promise<O>;
}

/** Options for the function form, `workflow(id, fn, options)` (#228). All optional. */
export interface WorkflowOptions<I extends z.ZodType = z.ZodType> {
  /** The flow's version, recorded on every run (default `0.0.0`). */
  readonly version?: string;
  readonly description?: string;
  /** Zod schema for the input, validated before the run starts. Without one, any JSON input is accepted as is. */
  readonly input?: I;
}

const WORKFLOW_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

/**
 * The function form's default input schema: any input as is (the runtime still requires JSON), and no input at all
 * (`undefined`) as `null`, so a flow that takes nothing can be run with nothing.
 */
const anyInput = (): z.ZodType => z.unknown().transform((value) => (value === undefined ? null : value));

/** Defines a flow with a Zod-typed input. */
export function workflow<I extends z.ZodType, O extends Json>(definition: WorkflowDefinition<I, O>): Workflow<I, O>;
/**
 * Defines a flow as a function of its input (#228). Steps (`step()`), `web.open`, `desktop.launch` and `secret()`
 * inside it find the run on their own, so the function takes no `ctx`.
 *
 * @example
 * export const greet = workflow("demo.greet", async (input: { name: string }) => {
 *   return await sayHello(input.name);
 * });
 */
export function workflow<I extends z.ZodType, O extends Json>(
  id: string,
  fn: (input: z.output<I>) => O | Promise<O>,
  options: WorkflowOptions<I> & { readonly input: I },
): Workflow<I, O>;
export function workflow<In = Json, O extends Json = Json>(
  id: string,
  fn: (input: In) => O | Promise<O>,
  options?: Omit<WorkflowOptions, "input">,
): Workflow<z.ZodType<In>, O>;
export function workflow(
  idOrDefinition: string | WorkflowDefinition<z.ZodType, Json>,
  fn?: (input: unknown) => Json | Promise<Json>,
  options: WorkflowOptions = {},
): Workflow {
  const definition: WorkflowDefinition<z.ZodType, Json> =
    typeof idOrDefinition === "string"
      ? {
          id: idOrDefinition,
          ...(options.version !== undefined ? { version: options.version } : {}),
          ...(options.description !== undefined ? { description: options.description } : {}),
          input: options.input ?? anyInput(),
          run:
            typeof fn === "function"
              ? async (_ctx, input) => fn(input)
              : (undefined as unknown as WorkflowDefinition<z.ZodType, Json>["run"]),
        }
      : idOrDefinition;
  if (!WORKFLOW_ID.test(definition.id)) {
    throw new Error(`workflow id "${definition.id}" must be lowercase words separated by dots or dashes`);
  }
  if (typeof definition.run !== "function") throw new Error(`workflow "${definition.id}" needs a run function`);
  const version = definition.version ?? "0.0.0";
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(version)) {
    throw new Error(`workflow "${definition.id}" has an invalid version "${version}" (for example 1.4.0)`);
  }
  return Object.freeze({ ...definition, version });
}
