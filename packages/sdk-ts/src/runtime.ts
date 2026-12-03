// SPDX-License-Identifier: Apache-2.0
// Runs flows on the kernel: input validation, the executor service (the journal by default), drivers and secrets.

import { hostname } from "node:os";
import type { TaskwrightKernel } from "@taskwright/core";
import { RunIdentitySchema } from "@taskwright/protocol";
import type {
  DriverProvider,
  RunEvent,
  RunEventSummary,
  RunIdentity,
  RunTrigger,
  TargetDescriptor,
  z,
} from "@taskwright/protocol";
import { assertJson, getExecutor } from "@taskwright/journal";
import type { Json, RunOutcome, StepContext, StepOptions, WorkflowContext } from "@taskwright/journal";
import { locatorOn, maskError } from "./locator.js";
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

/** The flow needs a driver that is not loaded, or a loaded driver cannot open targets. */
export class DriverUnavailableError extends Error {
  constructor(kind: "web" | "desktop", driverId: string, need: string) {
    super(
      `ctx.${kind} needs the "${driverId}" driver with ${need}(). Load it into the kernel first, ` +
        `for example ${kind === "web" ? "@taskwright/provider-playwright" : "@taskwright/provider-agent-desktop"}.`,
    );
    this.name = "DriverUnavailableError";
  }
}

export interface RuntimeOptions {
  /** A kernel with an executor loaded (e.g. `journalExecutorPlugin`) and the drivers the flows use. */
  readonly kernel: TaskwrightKernel;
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
}

export interface RunOptions {
  /** Identifies the run; run again with the same id to resume it. Use `newRunId()` for a new, unique one. */
  readonly runId: string;
  /** What started the run (default `{ kind: "sdk" }`); the CLI uses `cli`, schedules `schedule`, and so on. */
  readonly trigger?: RunTrigger;
}

export interface Runtime {
  /** Starts or resumes a run of `flow`. Resolves with completed, paused or failed; throws on invalid input. */
  run<I extends z.ZodType, O extends Json>(
    flow: Workflow<I, O>,
    input: z.input<I>,
    options: RunOptions,
  ): Promise<RunOutcome<O>>;
  /** Returns all structured run, step and action events recorded for `runId`. */
  events(runId: string): Promise<RunEvent[]>;
  /** Returns a compact summary of the events for `runId`, including `model_calls`. */
  eventSummary(runId: string): Promise<RunEventSummary>;
}

/** Name of the journaled step that records a run's input. Step names starting with `$` are reserved. */
export const INPUT_STEP = "$input";

interface WebDriver extends DriverProvider {
  getPage?(targetId: string): unknown;
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate(targetId: string, url: string): Promise<void>;
}

interface DesktopDriver extends DriverProvider {
  launchApp(app: string, options?: Record<string, unknown>): Promise<TargetDescriptor>;
  closeApp(targetId: string, options?: { force?: boolean }): Promise<void>;
}

function has<K extends string>(
  driver: DriverProvider | undefined,
  ...methods: K[]
): driver is DriverProvider & Record<K, unknown> {
  return (
    driver !== undefined &&
    methods.every((m) => typeof (driver as unknown as Record<string, unknown>)[m] === "function")
  );
}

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
  const defaultWorker = { id: `${hostname()}:${process.pid}`, host: hostname() };

  return {
    async run<I extends z.ZodType, O extends Json>(
      flow: Workflow<I, O>,
      input: z.input<I>,
      { runId, trigger }: RunOptions,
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

      return kernel.withRun(runId, (scope) =>
        executor.run<O>(
          runId,
          async (journal: WorkflowContext) => {
            const recorded = await journal.step(INPUT_STEP, () => data as Json, { readOnly: true });
            if (canonical(recorded) !== canonical(data as Json)) throw new InputMismatchError(runId);

            let activeStep: string | undefined;
            const observeAction =
              (targetId: string): LocatorActionObserver =>
              async (record) => {
                await executor.recordEvent(runId, {
                  type: record.ok ? "action.completed" : "action.failed",
                  ...(activeStep ? { step: activeStep } : {}),
                  target_id: targetId,
                  selector: record.selector,
                  action: record.action,
                  duration_ms: record.durationMs,
                  ...(record.error ? { error: record.error } : {}),
                  ...(record.errorCode ? { error_code: record.errorCode } : {}),
                });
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
                // Errors are masked before the journal records them (Threat Model T1).
                const guarded = async (step: StepContext) => {
                  activeStep = name;
                  try {
                    const result = await body(step);
                    if (postCondition && !(await postCondition(result))) throw new PostConditionError(name);
                    return result;
                  } catch (error) {
                    throw maskError(error, mask);
                  } finally {
                    activeStep = undefined;
                  }
                };
                return journal.step(name, guarded, rest as StepOptions<T>);
              }) as FlowContext["step"],
              web: {
                async open(url: string): Promise<WebPage> {
                  const driver = kernel.getDriver(webId);
                  if (!has(driver, "openPage", "closePage", "navigate"))
                    throw new DriverUnavailableError("web", webId, "openPage");
                  const web = driver as unknown as WebDriver;
                  const target = await web.openPage(url);
                  let closed = false;
                  const close = async () => {
                    if (closed) return;
                    closed = true;
                    await web.closePage(target.id);
                  };
                  scope.defer(close);
                  const onAction = observeAction(target.id);
                  return {
                    target,
                    locator: (selector, locatorOptions) =>
                      locatorOn(web, target.id, selector, mask, locatorOptions, onAction),
                    goto: (to) => web.navigate(target.id, to),
                    close,
                    playwright: <P>() => {
                      const raw = web.getPage?.(target.id);
                      if (!raw) throw new Error(`the "${webId}" driver does not expose a Playwright page`);
                      return raw as P;
                    },
                  };
                },
              },
              desktop: {
                async launch(app: string, launchOptions: LaunchOptions = {}): Promise<DesktopApp> {
                  const driver = kernel.getDriver(desktopId);
                  if (!has(driver, "launchApp", "closeApp"))
                    throw new DriverUnavailableError("desktop", desktopId, "launchApp");
                  const desktop = driver as unknown as DesktopDriver;
                  const target = await desktop.launchApp(app, { ...launchOptions });
                  let closed = false;
                  const close = async () => {
                    if (closed) return;
                    closed = true;
                    await desktop.closeApp(target.id);
                  };
                  scope.defer(close); // AGENTS.md §7: apps the flow launched are always closed
                  const onAction = observeAction(target.id);
                  return {
                    target,
                    locator: (selector, locatorOptions) =>
                      locatorOn(desktop, target.id, selector, mask, locatorOptions, onAction),
                    close,
                  };
                },
              },
              secrets: { ref: (name: string) => kernel.secrets.ref(name) },
            };
            try {
              return await flow.run(ctx, data);
            } catch (error) {
              throw maskError(error, mask);
            }
          },
          { identity },
        ),
      );
    },

    events(runId: string): Promise<RunEvent[]> {
      return getExecutor(kernel.services).events(runId);
    },

    eventSummary(runId: string): Promise<RunEventSummary> {
      return getExecutor(kernel.services).eventSummary(runId);
    },
  };
}
