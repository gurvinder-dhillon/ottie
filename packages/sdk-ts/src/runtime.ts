// SPDX-License-Identifier: Apache-2.0
// Runs flows on the kernel: input validation, the executor service (the journal by default), drivers and secrets.

import { hostname } from "node:os";
import { performance } from "node:perf_hooks";
import type { OttieKernel } from "@ottie-ai/core";
import { ACTION_PERFORM_EVENT, RunIdentitySchema, summarizeRunEvents } from "@ottie-ai/protocol";
import { findTraceService, latestAttempt } from "@ottie-ai/trace";
import type {
  ActionResult,
  DriverProvider,
  ParsedSelector,
  PluginActionDispatchEvent,
  PluginActionEvent,
  RunEvent,
  RunEventSummary,
  RunIdentity,
  RunTrigger,
  z,
} from "@ottie-ai/protocol";
import { PauseRequestError, assertJson, getExecutor } from "@ottie-ai/journal";
import type {
  Json,
  PauseResolution,
  RunInfo,
  RunOutcome,
  StepContext,
  StepOptions,
  WorkflowContext,
} from "@ottie-ai/journal";
import { maskError } from "./locator.js";
import { launchDesktopApp, openWebPage } from "./targets.js";
import { callerLocation, markInternal, relativeLocation } from "./location.js";
import { RunTracer } from "./tracing.js";
import { enterRun } from "./steps.js";
import { RunHealer } from "./healing.js";
import { DEFAULT_MODEL_CALL_BUDGET, createAi } from "./ai.js";
import type { ActiveStep, LockfileOptions } from "./healing.js";
import type { TraceOptions } from "./tracing.js";

markInternal(import.meta.url);
import type { LocatorActionObserver } from "./locator.js";
import type { DesktopApp, FlowContext, FlowStepOptions, LaunchOptions, WebPage, Workflow } from "./workflow.js";

/** The flow's input does not match its schema; nothing was journaled. */
export class InputValidationError extends Error {
  constructor(
    readonly workflowId: string,
    readonly issues: z.core.$ZodIssue[],
  ) {
    super(
      `input for workflow "${workflowId}" is invalid: ` +
        issues.map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`).join("; "),
    );
    this.name = "InputValidationError";
  }
}

/** A run was resumed with a different input from the one it started with. */
export class InputMismatchError extends Error {
  constructor(runId: string) {
    super(`run "${runId}" was started with a different input; a run's input cannot change when it resumes`);
    this.name = "InputMismatchError";
  }
}

/** A step's postCondition was false: the step is not journaled as done. */
export class PostConditionError extends Error {
  constructor(readonly step: string) {
    super(`postCondition of step "${step}" is false after the step ran`);
    this.name = "PostConditionError";
  }
}

/** A child run started with `ctx.callFlow` failed; the calling step fails with it. */
export class ChildRunFailedError extends Error {
  constructor(
    readonly childRunId: string,
    readonly childStep: string | undefined,
    readonly childError: string,
  ) {
    super(`child run "${childRunId}" failed${childStep ? ` at step "${childStep}"` : ""}: ${childError}`);
    this.name = "ChildRunFailedError";
  }
}

/** The run id `ctx.callFlow(name, …)` gives the child of `parentRunId`. */
export function childRunId(parentRunId: string, name: string): string {
  return `${parentRunId}/${name}`;
}

export interface RuntimeOptions {
  /** A kernel with an executor loaded (e.g. `journalExecutorPlugin`) and the drivers the flows use. */
  readonly kernel: OttieKernel;
  /** Driver id for `ctx.web` (default `playwright`). */
  readonly webDriver?: string;
  /** Driver id for `ctx.desktop` (default `provider-agent-desktop`). */
  readonly desktopDriver?: string;
  /** The project runs belong to (ADR-007 §2.4), e.g. `acme-finance`. Default `default`. */
  readonly project?: string;
  /** The environment runs execute in, e.g. `dev`, `staging` or `prod`. Default `dev`. */
  readonly environment?: string;
  /** This worker, recorded on every run it executes. Defaults to this host and process. */
  readonly worker?: { readonly id: string; readonly host: string };
  /** Write a trace bundle for every run, under `trace.dir` (PH1-T09). Off by default. */
  readonly trace?: TraceOptions;
  /**
   * At most this many model calls per run, over all its attempts (AI steps, PH1-T17). Default 50; `0` turns AI steps
   * off. A step that would go over fails with `ModelCallBudgetError` instead of spending.
   */
  readonly modelCallBudget?: number;
  /** @internal Lazily load a web or desktop driver into the kernel on first use (used by `createLocalRuntime`). */
  readonly ensureDriver?: (kind: "web" | "desktop", driverId: string) => Promise<void>;
}

export interface RunOptions {
  /** Identifies the run; run again with the same id to resume it. Use `newRunId()` for a new, unique one. */
  readonly runId: string;
  /** What started the run (default `{ kind: "sdk" }`); the CLI uses `cli`, schedules `schedule`, and so on. */
  readonly trigger?: RunTrigger;
  /** The flow's selector lockfile, for healing broken selectors (ADR-005, PH1-T03). */
  readonly lockfile?: LockfileOptions;
}

export interface Runtime {
  /** Starts or resumes a run of `flow`. Resolves with completed, paused or failed; throws on invalid input. */
  run<I extends z.ZodType, O extends Json>(
    flow: Workflow<I, O>,
    input: z.input<I>,
    options: RunOptions,
  ): Promise<RunOutcome<O>>;
  /**
   * Resolves a paused run: confirm the paused step happened (with its result), or allow it to run again. If the run
   * is a child (`ctx.callFlow`) whose parent is paused waiting on it, the parent is released too, so running the
   * parent again continues the child and then the parent. Then run the top-level run again with `run`.
   */
  resolvePause(runId: string, resolution: PauseResolution): Promise<void>;
  /** The child runs a run started with `ctx.callFlow`. */
  children(runId: string): Promise<RunInfo[]>;
  /** Returns all structured run, step and action events recorded for `runId`. */
  events(runId: string): Promise<RunEvent[]>;
  /** Returns a compact summary of the events for `runId`, including `model_calls`. */
  eventSummary(runId: string): Promise<RunEventSummary>;
}

/** Name of the journaled step that records a run's input. Step names starting with `$` are reserved. */
export const INPUT_STEP = "$input";

/** JSON with sorted keys, so equal inputs compare equal whatever their key order. */
function canonical(value: Json): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
}

/**
 * Creates a runtime that runs flows on `kernel`. The kernel must have an executor loaded (`journalExecutorPlugin`
 * for the built-in journal) and the drivers the flows use (Playwright for `ctx.web`, agent-desktop for `ctx.desktop`).
 */
export function createRuntime(options: RuntimeOptions): Runtime {
  const { kernel } = options;
  const webId = options.webDriver ?? "playwright";
  const desktopId = options.desktopDriver ?? "provider-agent-desktop";
  const mask = (text: string) => kernel.masker.maskString(text);
  const modelCallBudget = options.modelCallBudget ?? DEFAULT_MODEL_CALL_BUDGET;
  if (!Number.isInteger(modelCallBudget) || modelCallBudget < 0) {
    throw new Error(`modelCallBudget must be a whole number of calls, 0 or more (got ${modelCallBudget})`);
  }
  const defaultWorker = { id: `${hostname()}:${process.pid}`, host: hostname() };

  const runtime: Runtime = {
    async run<I extends z.ZodType, O extends Json>(
      flow: Workflow<I, O>,
      input: z.input<I>,
      { runId, trigger, lockfile }: RunOptions,
    ) {
      const parsed = flow.input.safeParse(input);
      if (!parsed.success) throw new InputValidationError(flow.id, parsed.error.issues);
      const data = parsed.data as z.output<I>;
      assertJson(data, `the input of workflow "${flow.id}"`);
      const executor = getExecutor(kernel.services);
      // Identity strings are masked: a trigger id from a webhook or queue may carry a secret (Threat Model T1).
      const identity: RunIdentity = RunIdentitySchema.parse({
        project: options.project ?? "default",
        environment: options.environment ?? "dev",
        flow: { id: flow.id, version: flow.version ?? "0.0.0" },
        trigger: { kind: trigger?.kind ?? "sdk", ...(trigger?.id ? { id: mask(trigger.id) } : {}) },
        worker: options.worker ?? defaultWorker,
      });

      const tracer = options.trace ? new RunTracer(options.trace, runId, mask) : undefined;
      const healer = lockfile
        ? new RunHealer(
            lockfile,
            flow.id,
            mask,
            async (event) => {
              await executor.recordEvent(runId, event);
            },
            (heal) => tracer?.healAccepted(heal),
          )
        : undefined;
      const traceRoot = options.trace?.root ?? process.cwd();
      const where = (location: string | undefined) => location && relativeLocation(location, traceRoot);
      let outcome: RunOutcome<O> | undefined;
      try {
        outcome = await runFlow();
        return outcome;
      } finally {
        // The bundle and the exporters record whatever happened; neither ever changes the run's outcome.
        const status = outcome?.status ?? "failed";
        await tracer?.finish(status, executor, runId, identity).catch(() => undefined);
        await exportRun(status).catch(() => undefined);
        healer?.finish();
      }

      /** Hands this attempt to the loaded `trace` service (e.g. OpenTelemetry), if there is one (ADR-006). */
      async function exportRun(status: "completed" | "paused" | "failed"): Promise<void> {
        const service = findTraceService(kernel.services);
        if (!service) return;
        const events = latestAttempt(await executor.events(runId));
        await service.exportRun({
          runId,
          identity,
          status,
          events,
          summary: summarizeRunEvents(events, runId),
          ...(tracer ? { bundleDir: tracer.dir } : {}),
        });
      }

      function runFlow(): Promise<RunOutcome<O>> {
        return kernel.withRun(runId, (scope) =>
          executor.run<O>(
            runId,
            async (journal: WorkflowContext) => {
              const recorded = await journal.step(INPUT_STEP, () => data as Json, { readOnly: true });
              if (canonical(recorded) !== canonical(data as Json)) throw new InputMismatchError(runId);

              let activeStep: string | undefined;
              let activeInfo: ActiveStep | undefined;
              const observeAction =
                (targetId: string): LocatorActionObserver =>
                async (record) => {
                  if (record.secret) tracer?.secretTyped(targetId);
                  await executor.recordEvent(runId, {
                    type: record.ok ? "action.completed" : "action.failed",
                    ...(activeStep ? { step: activeStep } : {}),
                    target_id: targetId,
                    selector: record.selector,
                    action: record.action,
                    duration_ms: record.durationMs,
                    ...(record.error ? { error: record.error } : {}),
                    ...(record.errorCode ? { error_code: record.errorCode } : {}),
                    ...(record.location ? { location: where(record.location) } : {}),
                  });
                };

              const hooks = {
                mask,
                observe: observeAction,
                locatorHooks: {
                  beforeAction: (event: PluginActionEvent) =>
                    kernel.runBeforeActionHooks(
                      { runId, ...(activeStep ? { stepId: activeStep } : {}), targetId: event.targetId },
                      event,
                    ),
                  performAction: async (
                    event: PluginActionEvent,
                    perform: (event: PluginActionEvent) => Promise<ActionResult>,
                  ) => {
                    let dispatchedEvent = event;
                    const payload: PluginActionDispatchEvent = {
                      ...event,
                      runId,
                      ...(activeStep ? { stepId: activeStep } : {}),
                    };
                    const result = await kernel.events.dispatch<PluginActionDispatchEvent, ActionResult>(
                      ACTION_PERFORM_EVENT,
                      payload,
                      async (current) => {
                        dispatchedEvent = current;
                        return perform(current);
                      },
                    );
                    return { event: dispatchedEvent, result };
                  },
                  afterAction: (event: PluginActionEvent, result: ActionResult) =>
                    kernel.runAfterActionHooks(
                      { runId, ...(activeStep ? { stepId: activeStep } : {}), targetId: event.targetId },
                      event,
                      result,
                    ),
                  onTargetNotFound: (targetId: string, selector: ParsedSelector) =>
                    kernel.runOnTargetNotFoundHooks(
                      { runId, ...(activeStep ? { stepId: activeStep } : {}), targetId },
                      selector,
                    ),
                },
                ...(healer
                  ? {
                      locatorOptions: (selector: string, driverId: string) =>
                        healer.locatorOptions(selector, driverId, () => activeInfo),
                    }
                  : {}),
              };
              /** Closes the target when the run ends, and traces it while it is open. */
              const traced = <H extends WebPage | DesktopApp>(driver: unknown, handle: H, page?: unknown): H => {
                const untrack = driver ? tracer?.track(driver as DriverProvider, handle.target, page) : undefined;
                const close = async () => {
                  untrack?.();
                  await handle.close();
                };
                scope.defer(close);
                return { ...handle, close };
              };
              const rawPage = (page: WebPage): unknown => {
                try {
                  return page.playwright();
                } catch {
                  return undefined;
                }
              };
              const ctx: FlowContext = {
                runId,
                step: (<T extends Json>(
                  name: string,
                  body: (step: StepContext) => T | Promise<T>,
                  stepOptions: FlowStepOptions<T> = {},
                ): Promise<T> => {
                  if (name.startsWith("$")) throw new Error(`step names starting with "$" are reserved ("${name}")`);
                  const { postCondition, ...rest } = stepOptions;
                  const location = tracer ? where(callerLocation()) : undefined;
                  // Errors are masked before the journal records them (Threat Model T1).
                  const guarded = async (step: StepContext) => {
                    activeStep = name;
                    activeInfo = { name, hasPostCondition: postCondition !== undefined };
                    const startedAt = new Date();
                    const startedPerf = performance.now();
                    let status: "completed" | "failed" | "paused" = "completed";
                    let failure: string | undefined;
                    try {
                      const result = await body(step);
                      if (postCondition && !(await postCondition(result))) throw new PostConditionError(name);
                      return result;
                    } catch (error) {
                      status = error instanceof PauseRequestError ? "paused" : "failed";
                      const masked = maskError(error, mask);
                      failure = masked instanceof Error ? masked.message : String(masked);
                      throw masked;
                    } finally {
                      activeStep = undefined;
                      activeInfo = undefined;
                      await healer?.stepEnded(name, status === "completed").catch(() => undefined);
                      await tracer
                        ?.stepEnded(name, location, startedAt, startedPerf, status, failure)
                        .catch(() => undefined);
                    }
                  };
                  return journal.step(name, guarded, rest as StepOptions<T>);
                }) as FlowContext["step"],
                callFlow: <CI extends z.ZodType, CO extends Json>(
                  name: string,
                  child: Workflow<CI, CO>,
                  childInput: z.input<CI>,
                ): Promise<CO> => {
                  const childId = childRunId(runId, name);
                  // The child run is idempotent by its run id, so re-running this step resumes or replays the child.
                  return ctx.step(
                    name,
                    async () => {
                      const outcome = await runtime.run(child, childInput, {
                        runId: childId,
                        trigger: { kind: "flow", id: runId },
                      });
                      if (outcome.status === "completed") return outcome.result as Json;
                      if (outcome.status === "paused") {
                        throw new PauseRequestError(
                          `child run "${childId}" is paused at step "${outcome.step}": ${outcome.reason}`,
                        );
                      }
                      throw new ChildRunFailedError(childId, outcome.step, outcome.error);
                    },
                    { idempotencyKey: childId },
                  ) as Promise<CO>;
                },
                web: {
                  async open(url: string): Promise<WebPage> {
                    if (!kernel.getDriver(webId)) await options.ensureDriver?.("web", webId);
                    const driver = kernel.getDriver(webId);
                    // When requests are traced, open blank and navigate once listening, so the first request counts.
                    const listen = tracer?.recordsNetwork === true;
                    const page = await openWebPage(driver, webId, listen ? "about:blank" : url, hooks);
                    const handle = traced(driver, page, rawPage(page));
                    if (listen) await handle.goto(url);
                    return handle;
                  },
                },
                desktop: {
                  async launch(app: string, launchOptions: LaunchOptions = {}): Promise<DesktopApp> {
                    const id = launchOptions.driverId ?? desktopId;
                    if (!kernel.getDriver(id)) await options.ensureDriver?.("desktop", id);
                    const desktop: DesktopApp = await launchDesktopApp(
                      kernel.getDriver(id),
                      id,
                      app,
                      launchOptions,
                      hooks,
                    );
                    return traced(kernel.getDriver(id), desktop); // closed when the run ends (AGENTS.md §7)
                  },
                },
                secrets: { ref: (name: string) => kernel.secrets.ref(name) },
                ai: createAi({
                  services: kernel.services,
                  mask,
                  step: ((name, body, stepOptions) => ctx.step(name, body, stepOptions)) as FlowContext["step"],
                  recordEvent: (event) => executor.recordEvent(runId, event),
                  modelCalls: async () => (await executor.eventSummary(runId)).model_calls,
                  budget: modelCallBudget,
                }),
              };
              try {
                // Function-style steps and `web.open` find this run through AsyncLocalStorage (#228).
                return await enterRun(ctx, () => flow.run(ctx, data));
              } catch (error) {
                throw maskError(error, mask);
              }
            },
            { identity },
          ),
        );
      }
    },

    async resolvePause(runId: string, resolution: PauseResolution): Promise<void> {
      const executor = getExecutor(kernel.services);
      await executor.resolvePause(runId, resolution);
      // Release each ancestor that is paused waiting on this child (ctx.callFlow), so a rerun continues the chain.
      let current = await executor.getRun(runId);
      while (current?.identity?.trigger.kind === "flow" && current.identity.trigger.id) {
        const parent = await executor.getRun(current.identity.trigger.id);
        const waiting =
          parent?.status === "paused" &&
          parent.pausedStep !== undefined &&
          childRunId(parent.runId, parent.pausedStep) === current.runId;
        if (!parent || !waiting || parent.pausedStep === undefined) break;
        await executor.resolvePause(parent.runId, { step: parent.pausedStep, rerun: true });
        current = parent;
      }
    },

    children(runId: string): Promise<RunInfo[]> {
      return getExecutor(kernel.services).listRuns({ triggerKind: "flow", triggerId: runId });
    },

    events(runId: string): Promise<RunEvent[]> {
      return getExecutor(kernel.services).events(runId);
    },

    eventSummary(runId: string): Promise<RunEventSummary> {
      return getExecutor(kernel.services).eventSummary(runId);
    },
  };
  return runtime;
}
