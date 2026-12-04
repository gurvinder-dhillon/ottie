---
title: "TypeScript SDK API Reference"
---

# TypeScript SDK API Reference (`@taskwright/sdk`)

Generated from the SDK's type declarations by `scripts/gen-api-reference.mjs`. Do not edit by hand: CI fails
if this page is out of date. To change it, edit the doc comments in `packages/sdk-ts/src` and run
`pnpm build && pnpm docs:api`.

Write a flow with `workflow()` and run it with `createRuntime()`. Each step is durable (ADR-004):

```ts
import { createRuntime, journalExecutorPlugin, workflow, z } from "@taskwright/sdk";

export const submitInvoice = workflow({
  id: "finance.submit-invoice",
  input: z.object({ portal: z.string().url(), invoice: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step("submit-invoice", async () => {
      await page.locator("id=invoice-number").fill(input.invoice);
      await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
      await page.locator("role=button[name='Submit Invoice']").click();
      return input.invoice;
    });
  },
});
```

## Functions

### childRunId

The run id `ctx.callFlow(name, …)` gives the child of `parentRunId`.

```ts
function childRunId(parentRunId: string, name: string): string;
```

### createRuntime

Creates a runtime that runs flows on `kernel`. The kernel must have an executor loaded (`journalExecutorPlugin`
for the built-in journal) and the drivers the flows use (Playwright for `ctx.web`, agent-desktop for `ctx.desktop`).

```ts
function createRuntime(options: RuntimeOptions): Runtime;
```

### targetName

The target name of a selector (ADR-005 §2.2): its last segment's name, automation id or text, else the selector.

```ts
function targetName(selector: string): string;
```

### workflow

Defines a flow with a Zod-typed input.

```ts
function workflow<I extends z.ZodType, O extends Json>(definition: WorkflowDefinition<I, O>): Workflow<I, O>;
```

## Classes

### ActionFailedError

An action on an element failed (not found in time, not actionable, unsupported, …).

```ts
class ActionFailedError extends Error {
  readonly selector: string;
  readonly action: ActionRequest["kind"];
  readonly code: ActionError["code"];
  readonly retryable: boolean;
}
```

### ChildRunFailedError

A child run started with `ctx.callFlow` failed; the calling step fails with it.

```ts
class ChildRunFailedError extends Error {
  readonly childRunId: string;
  readonly childStep: string | undefined;
  readonly childError: string;
  constructor(childRunId: string, childStep: string | undefined, childError: string);
}
```

### DriverNotInstalledError

A driver package library mode needs is not installed.

```ts
class DriverNotInstalledError extends Error {
  constructor(kind: "web" | "desktop");
}
```

### DriverUnavailableError

The flow needs a driver that is not loaded, or a loaded driver cannot open targets.

```ts
class DriverUnavailableError extends Error {
  constructor(kind: "web" | "desktop", driverId: string, need: string);
}
```

### InputMismatchError

A run was resumed with a different input from the one it started with.

```ts
class InputMismatchError extends Error {
  constructor(runId: string);
}
```

### InputValidationError

The flow's input does not match its schema; nothing was journaled.

```ts
class InputValidationError extends Error {
  readonly workflowId: string;
  readonly issues: z.core.$ZodIssue[];
  constructor(workflowId: string, issues: z.core.$ZodIssue[]);
}
```

### Locator

A lazy handle to elements on a target; nothing is resolved until an action or query runs.

```ts
class Locator {
  private readonly engine;
  private readonly mask;
  private readonly onAction?;
  /** The selector this locator resolves, e.g. `role=button[name='Save']`. */
  get selector(): string;
  /** A locator for elements matching `selector` inside this one. */
  locator(selector: string): Locator;
  nth(index: number): Locator;
  first(): Locator;
  /** How many elements match now (no waiting). */
  count(): Promise<number>;
  /** Whether a matching element is visible now (no waiting). Useful in `check` and `postCondition`. */
  isVisible(): Promise<boolean>;
  /**
   * Waits until the element reaches `state` (`"visible"` by default, or `"hidden"`, `"attached"`, `"detached"`)
   * and, when `hasText` is given, matches that substring or RegExp. On web targets it delegates to Playwright's
   * `locator.waitFor`; on desktop drivers it polls snapshots.
   */
  waitFor(options?: WaitForOptions): Promise<void>;
  click(options?: LocatorOptions): Promise<void>;
  /** Replaces the element's value. Pass `ctx.secrets.ref(name)` for secrets: the driver injects the value. */
  fill(value: TextOrSecret, options?: LocatorOptions): Promise<void>;
  type(text: TextOrSecret, options?: LocatorOptions): Promise<void>;
  press(key: string, options?: LocatorOptions): Promise<void>;
  select(value: string, options?: LocatorOptions): Promise<void>;
  check(checked?: boolean, options?: LocatorOptions): Promise<void>;
  hover(options?: LocatorOptions): Promise<void>;
  focus(options?: LocatorOptions): Promise<void>;
  /**
   * The element's text as the driver's snapshot shows it (its value, else its name). It waits for the element like
   * an action does, but performs no driver action, so it works for labels that have no interactive handle.
   */
  textContent(options?: LocatorOptions): Promise<string>;
  /** Reads the element's text (default), value, name or checked state. */
  read(property?: "text" | "value" | "name" | "checked", options?: LocatorOptions): Promise<unknown>;
  private act;
}
```

### PostConditionError

A step's postCondition was false: the step is not journaled as done.

```ts
class PostConditionError extends Error {
  readonly step: string;
  constructor(step: string);
}
```

### RunHealer

Healing for one run: lockfile fingerprints, rung 1 and rung 2, and the post-condition rule (ADR-005). The SDK's
runtime uses it, and so does the kernel server for runs driven from other languages (`taskwright kernel`).

```ts
class RunHealer {
  private readonly options;
  private readonly mask;
  private readonly record;
  /** Called for every accepted heal, with the healed target's new fingerprint (the trace keeps it). */
  private readonly onAccepted?;
  private readonly session;
  private readonly pending;
  private readonly reported;
  private dirty;
  constructor(
    options: LockfileOptions,
    flowId: string,
    mask: (text: string) => string,
    record: (event: RunEventInput) => Promise<void>,
    /** Called for every accepted heal, with the healed target's new fingerprint (the trace keeps it). */
    onAccepted?:
      | ((heal: {
          step: string;
          lock_key: string;
          target: string;
          strategy: string;
          score?: number;
          fingerprint: LockfileFingerprint;
        }) => void)
      | undefined,
  );
  /** Locator options that heal `selector` and, in update mode, record its fingerprint. */
  locatorOptions(selector: string, driverId: string, step: () => ActiveStep | undefined): LocatorOptions;
  /** Called when a step's body finished: `ok` is true only if it completed and its postCondition passed. */
  stepEnded(stepName: string, ok: boolean): Promise<void>;
  /** Writes the lockfile when update mode changed it; returns the path written, if any. */
  finish(): string | undefined;
  private heal;
  private remember;
}
```

## Interfaces

### ActiveStep

The step a locator acts in, as the healer needs it.

```ts
interface ActiveStep {
  readonly name: string;
  readonly hasPostCondition: boolean;
}
```

### DesktopApp

An app launched by `ctx.desktop.launch`. Taskwright only acts on apps it launched; it closes when the run ends.

```ts
interface DesktopApp {
  readonly target: TargetDescriptor;
  locator(selector: string, options?: LocatorOptions): Locator;
  close(): Promise<void>;
}
```

### DesktopLaunchOptions

```ts
interface DesktopLaunchOptions extends LibraryOptions, LaunchOptions {}
```

### FlowContext

What a flow's `run` function receives.

```ts
interface FlowContext {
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
}
```

### FlowStepOptions

Options for `ctx.step` (ADR-004 §2.4).

```ts
interface FlowStepOptions<T> {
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
```

### LaunchOptions

```ts
interface LaunchOptions {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}
```

### LibraryApp

A desktop app launched in library mode. Close it, or declare it with `await using`, to quit the app.

```ts
interface LibraryApp extends DesktopApp, AsyncDisposable {}
```

### LibraryOptions

```ts
interface LibraryOptions {
  /** Where `secrets.ref(name)` values come from (default: environment variables). Resolved values are masked. */
  readonly secrets?: SecretStoreProvider;
  /**
   * Creates the driver to use instead of the default one: a `DriverProvider` with `openPage` for web, `launchApp`
   * for desktop. Pass it the given `secretResolver`, which resolves `secrets.ref()` and masks the values. The driver
   * is disposed when the page or app closes.
   */
  readonly driver?: (context: { readonly secretResolver: SecretStoreProvider }) => DriverProvider;
}
```

### LibraryPage

A web page opened in library mode. Close it, or declare it with `await using`, to close the browser too.

```ts
interface LibraryPage extends WebPage, AsyncDisposable {}
```

### LockfileOptions

```ts
interface LockfileOptions {
  /** The flow's file; its lockfile sits next to it (`invoice.flow.ts` → `invoice.lock.json`, ADR-005 §2.1). */
  readonly flowPath: string;
  /** Environment overlay to read (`invoice.lock.staging.json`, ADR-005 §2.5). */
  readonly environment?: string;
  /**
   * Local development only: record a fingerprint for every target a step acts on, and write accepted heals to the
   * working copy (ADR-005 §7). Off by default, so production runs never change the committed lockfile.
   */
  readonly update?: boolean;
}
```

### RunOptions

```ts
interface RunOptions {
  /** Identifies the run; run again with the same id to resume it. Use `newRunId()` for a new, unique one. */
  readonly runId: string;
  /** What started the run (default `{ kind: "sdk" }`); the CLI uses `cli`, schedules `schedule`, and so on. */
  readonly trigger?: RunTrigger;
  /** The flow's selector lockfile, for healing broken selectors (ADR-005, PH1-T03). */
  readonly lockfile?: LockfileOptions;
}
```

### Runtime

```ts
interface Runtime {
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
```

### RuntimeOptions

```ts
interface RuntimeOptions {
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
  readonly worker?: {
    readonly id: string;
    readonly host: string;
  };
  /** Write a trace bundle for every run, under `trace.dir` (PH1-T09). Off by default. */
  readonly trace?: TraceOptions;
}
```

### TraceOptions

```ts
interface TraceOptions {
  /** Folder that holds one bundle per run, e.g. `.taskwright/traces`. */
  readonly dir: string;
  /** Code locations are written relative to this folder (default: the working directory). */
  readonly root?: string;
  /** Record each open target's UI tree and its diff after every step (default true). */
  readonly snapshots?: boolean;
  /**
   * Take a screenshot of each open target after every step (default true). A target a secret was typed into is only
   * captured when its driver can redact the field (`redactedScreenshots`); otherwise the skip is recorded.
   */
  readonly screenshots?: boolean;
  /** Record web requests: method, URL without query values, status and timing; never headers or bodies (default true). */
  readonly network?: boolean;
}
```

### WebOpenOptions

```ts
interface WebOpenOptions extends LibraryOptions {
  /** Launch Chromium headless (default true). Ignored when `browser` or `driver` is given. */
  readonly headless?: boolean;
  /** An existing Playwright `Browser` to open the page in; it stays open when the page closes. */
  readonly browser?: unknown;
}
```

### WebPage

A page opened by `ctx.web.open`. It closes when the run ends.

```ts
interface WebPage {
  readonly target: TargetDescriptor;
  locator(selector: string, options?: LocatorOptions): Locator;
  goto(url: string): Promise<void>;
  close(): Promise<void>;
  /**
   * The raw Playwright `Page` behind this target, for existing Playwright code (PH1-T33). Use it inside `ctx.step`,
   * so the step is journaled and replays on resume. Secrets still go through `locator(...).fill(ctx.secrets.ref(...))`:
   * the raw page never sees them. Example: `const pw = page.playwright<import("playwright").Page>()`.
   * Throws if the web driver is not Playwright.
   */
  playwright<P = unknown>(): P;
}
```

### Workflow

A flow, created by `workflow()`. Run it with `createRuntime(...).run(flow, input, { runId })`.

```ts
interface Workflow<I extends z.ZodType = z.ZodType, O extends Json = Json> {
  readonly id: string;
  /** Recorded on every run (ADR-007 §2.4). Defaults to `0.0.0`. */
  readonly version: string;
  readonly description?: string;
  readonly input: I;
  readonly run: (ctx: FlowContext, input: z.output<I>) => Promise<O>;
}
```

### WorkflowDefinition

```ts
interface WorkflowDefinition<I extends z.ZodType, O extends Json> {
  /** Stable id, lowercase and dotted, e.g. `finance.reconcile-invoice`. */
  readonly id: string;
  /** The flow's version, recorded on every run so reports can compare versions (default `0.0.0`). */
  readonly version?: string;
  readonly description?: string;
  /** Zod schema for the input; it is validated before the run starts. */
  readonly input: I;
  readonly run: (ctx: FlowContext, input: z.output<I>) => Promise<O>;
}
```

## Types

### Widen

Widens literal types (`42` to `number`, `true` to `boolean`), so a step's result has the type people expect.

```ts
type Widen<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends readonly (infer U)[]
        ? Widen<U>[]
        : T extends object
          ? {
              -readonly [K in keyof T]: Widen<T[K]>;
            }
          : T;
```

## Constants

### desktop

```ts
const desktop: {
  /**
   * Launches `app` (a bundle id, name or path), never attaching to an instance that is already open (AGENTS.md
   * §7). Close the app (or use `await using`) to quit it.
   *
   * @example
   * await using app = await desktop.launch("com.example.Invoices");
   * await app.locator("id=invoice-number").fill("INV-1");
   */
  launch(app: string, options?: DesktopLaunchOptions): Promise<LibraryApp>;
};
```

### INPUT_STEP

Name of the journaled step that records a run's input. Step names starting with `$` are reserved.

```ts
const INPUT_STEP = "$input";
```

### secrets

```ts
const secrets: {
  /** A reference to the secret `name`. The driver resolves it as it types; your code never sees the value. */
  ref(name: string): SecretRef;
};
```

### web

```ts
const web: {
  /**
   * Opens `url` in a new browser page, with no kernel, journal or config to set up. Close the page (or use
   * `await using`) to close the browser.
   *
   * @example
   * await using page = await web.open("https://example.com/login");
   * await page.locator("role=textbox[name='Password']").fill(secrets.ref("PORTAL_PASSWORD"));
   */
  open(url: string, options?: WebOpenOptions): Promise<LibraryPage>;
};
```

## Re-exported

| From                   | Names                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@taskwright/journal`  | `Json`, `PauseResolution`, `RunFilter`, `RunInfo`, `RunOutcome`, `StepContext`, `journalExecutorPlugin`                                                                                                |
| `@taskwright/locators` | `LocatorOptions`, `WaitForOptions`                                                                                                                                                                     |
| `@taskwright/protocol` | `RunEvent`, `RunEventInput`, `RunEventSummary`, `RunIdentity`, `RunTrigger`, `SecretRef`, `TargetDescriptor`, `TextOrSecret`, `WaitForState`, `formatRunEventsJsonl`, `newRunId`, `summarizeRunEvents` |
| `zod`                  | `z`                                                                                                                                                                                                    |
