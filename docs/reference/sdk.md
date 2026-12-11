---
title: "TypeScript SDK API Reference"
---

# TypeScript SDK API Reference (`@ottie-ai/sdk`)

Generated from the SDK's type declarations by `scripts/gen-api-reference.mjs`. Do not edit by hand: CI fails
if this page is out of date. To change it, edit the doc comments in `packages/sdk-ts/src` and run
`pnpm build && pnpm docs:api`.

Write a flow as named, durable steps (`step()`, ADR-004 semantics) called from `workflow()`, and run it with
`createLocalRuntime()` or `ottie run`. The explicit form, `workflow({ id, input, run(ctx, input) })` with
`ctx.step`, is equivalent (ADR-009):

```ts
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const submitToPortal = step("submit-invoice", async (page: WebPage, invoice: string) => {
  await page.locator("id=invoice-number").fill(invoice);
  await page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
  await page.locator("role=button[name='Submit Invoice']").click();
  return invoice;
});

export const submitInvoice = workflow(
  "finance.submit-invoice",
  async (input) => submitToPortal(await web.open(input.portal), input.invoice),
  { input: z.object({ portal: z.string().url(), invoice: z.string() }) },
);
```

## Functions

### aiRequest

The request an AI step sends: the same for both SDKs, so Python and TypeScript ask the model the same thing. The
input and instructions are not masked yet; `callModel` masks them.

```ts
function aiRequest(
  kind: AiStepKind,
  options: {
    input: string | Json;
    instructions?: string;
    model?: string;
    maxOutputTokens?: number;
  },
  schema: Record<string, unknown>,
): LlmGenerateRequest;
```

### callModel

One model call for step `step`: checks there is a provider and budget left, masks the request, calls the `llm`
service, and records `model.called` (counted, with tokens and cost) or `model.failed` (not counted).

```ts
function callModel(deps: ModelCallDeps, step: string, request: LlmGenerateRequest): Promise<LlmGenerateResult>;
```

### childRunId

The run id `ctx.callFlow(name, …)` gives the child of `parentRunId`.

```ts
function childRunId(parentRunId: string, name: string): string;
```

### createAi

```ts
function createAi(deps: AiDeps): FlowAi;
```

### createLocalRuntime

Creates a ready-to-run local Ottie runtime in one call (PH1-T42):
loads `ottie.config.json` plugins/profiles (when present), registers the SQLite journal
and environment secrets, and loads web/desktop drivers lazily on first use.

```ts
function createLocalRuntime(options?: LocalRuntimeOptions): Promise<LocalRuntime>;
```

### createRuntime

Creates a runtime that runs flows on `kernel`. The kernel must have an executor loaded (`journalExecutorPlugin`
for the built-in journal) and the drivers the flows use (Playwright for `ctx.web`, agent-desktop for `ctx.desktop`).

```ts
function createRuntime(options: RuntimeOptions): Runtime;
```

### flowContext

The running workflow's context: its `runId`, `ai`, `callFlow` and the rest of today's `ctx`. Most flows never need
it; it is the escape hatch while the function-style API grows. Throws `NotInWorkflowError` outside a run.

```ts
function flowContext(): FlowContext;
```

### loadConfiguredPlugins

Loads plugins declared in `ottie.config.json` into `kernel`:

- Every package plugin uses the standard `createPlugin(context)` factory
  (receiving the kernel's lazy masking `secretResolver` and configured
  `options`) or a default `DefinedPlugin` export.
- Pinned ADR-003 entries (`PluginConfigEntry`) verify SHA-256 checksums via
  `kernel.loadPluginFromConfig`.
- Single-file plugins in `.ottie/plugins/` are loaded in filename order.
- Secrets providers are recognised by the `"secrets"` service they declare
  (ADR-006); if none was declared after loading configured plugins, falls
  back to `createEnvSecretsPlugin()`.

```ts
function loadConfiguredPlugins(
  kernel: OttieKernel,
  cwd: string,
  plugins: readonly OttiePluginSpec[] | undefined,
): Promise<void>;
```

### loadProjectConfig

Reads `ottie.config.json` from `cwd` when present, validating that no
inline secret values are stored in configuration (Threat Model T1).

```ts
function loadProjectConfig(cwd: string): OttieConfig;
```

### modelCallBudgetSetting

The `modelCallBudget` setting (PH1-T17): at most this many model calls per run. It is a setting, so an environment
profile can lower it (for example `0` in `prod`, so no AI step runs there).

```ts
function modelCallBudgetSetting(settings: Readonly<Record<string, unknown>>): number | undefined;
```

### resolveEnvironmentProfile

Resolves the active environment profile (`explicitEnv`, config's `environment`, or `dev`),
returning its project name, environment name, journal path, plugins, and merged settings.

```ts
function resolveEnvironmentProfile(cwd: string, explicitEnv?: string): ResolvedEnvironmentConfig;
```

### resolveJournalPath

Resolves the SQLite journal path from `explicitDb`, the active environment profile,
`ottie.config.json`, or the default, creating parent directories if needed.

```ts
function resolveJournalPath(cwd: string, explicitDb?: string, env?: string): string;
```

### resolvePluginPackage

Where a plugin package resolves from `cwd` (the same rules the loader uses), or `undefined` if it does not.

```ts
function resolvePluginPackage(pkgName: string, cwd: string): string | undefined;
```

### resolveRunScope

The project and environment recorded on runs: the config's `name` (or the folder name, made lowercase), and
`env`, the config's `environment`, or `dev`.

```ts
function resolveRunScope(
  cwd: string,
  env?: string,
): {
  project: string;
  environment: string;
  modelCallBudget?: number;
};
```

### secret

A reference to the secret `name`, inside a workflow or in library mode: `secrets.ref(name)`, shorter (#228). The
driver resolves it as it types; your code never sees the value.

```ts
function secret(name: string): SecretRef;
```

### step

Defines a durable step as an ordinary async function. Each call is one journaled step (ADR-004): its result is
recorded, and on resume a completed call returns the recorded result without running. State-changing steps should
declare `check`, `idempotencyKey` or `retry: "never"`; without them an interrupted call pauses the run.

The arguments are not journaled: on resume, a completed call returns its recorded result whatever it is passed.

```ts
function step<A extends readonly unknown[], T extends Json>(
  name: string,
  fn: (...args: A) => T | Promise<T>,
  options?: StepFunctionOptions<A, NoInfer<Widen<T>>>,
): Step<A, Widen<T>>;
```

### stepContext

The running step's journal context (its `idempotencyKey`), for code inside a step body. Throws outside a step.

```ts
function stepContext(): StepContext;
```

### targetName

The target name of a selector (ADR-005 §2.2): its last segment's name, automation id or text, else the selector.

```ts
function targetName(selector: string): string;
```

### workflow

Defines a flow with a Zod-typed input.
Defines a flow as a function of its input (#228). Steps (`step()`), `web.open`, `desktop.launch` and `secret()`
inside it find the run on their own, so the function takes no `ctx`.

```ts
function workflow<I extends z.ZodType, O extends Json>(definition: WorkflowDefinition<I, O>): Workflow<I, O>;
function workflow<I extends z.ZodType, O extends Json>(
  id: string,
  fn: (input: z.output<I>) => O | Promise<O>,
  options: WorkflowOptions<I> & {
    readonly input: I;
  },
): Workflow<I, O>;
function workflow<In = Json, O extends Json = Json>(
  id: string,
  fn: (input: In) => O | Promise<O>,
  options?: Omit<WorkflowOptions, "input">,
): Workflow<z.ZodType<In>, O>;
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

### AiOutputError

The model's answer does not match the schema. The call is still counted.

```ts
class AiOutputError extends Error {
  readonly step: string;
  readonly issues: readonly string[];
  constructor(step: string, issues: readonly string[]);
}
```

### AiProviderMissingError

No `llm` service is loaded: the project has no model provider configured.

```ts
class AiProviderMissingError extends Error {
  constructor();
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

### ConfigSecretViolationError

Thrown when `ottie.config.json` contains a literal secret value instead
of a `{ "$secret": "NAME" }` reference or a secrets plugin (Threat Model T1).

```ts
class ConfigSecretViolationError extends Error {
  readonly configPath: string;
  readonly fieldPath: string;
  constructor(configPath: string, fieldPath: string);
}
```

### DriverNotInstalledError

A driver package library mode needs is not installed.

```ts
class DriverNotInstalledError extends Error {
  constructor(kind: "web" | "desktop", driverId?: string);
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
  /** Replaces the element's value. Pass `secret(name)` (or `ctx.secrets.ref(name)`) for secrets: the driver injects the value. */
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
  /**
   * The element's bounds in the target's coordinates (CSS pixels for a page, points for a window), or `undefined` if
   * the driver reports none. Waits for the element like `textContent`. Used to mask it in a screenshot (PH1-T07).
   */
  boundingBox(options?: LocatorOptions): Promise<Rect | undefined>;
  /** Reads the element's text (default), value, name or checked state. */
  read(property?: "text" | "value" | "name" | "checked", options?: LocatorOptions): Promise<unknown>;
  private act;
}
```

### LowConfidenceError

The model's confidence is below the step's `minConfidence`; the step fails instead of using a doubtful answer.

```ts
class LowConfidenceError extends Error {
  readonly step: string;
  readonly confidence: number;
  readonly minConfidence: number;
  constructor(step: string, confidence: number, minConfidence: number);
}
```

### ModelCallBudgetError

The run has made as many model calls as its budget allows.

```ts
class ModelCallBudgetError extends Error {
  readonly step: string;
  readonly budget: number;
  constructor(step: string, budget: number);
}
```

### NotInWorkflowError

A flow-only call (a step, `flowContext()`) was made outside a running workflow.

```ts
class NotInWorkflowError extends Error {
  readonly what: string;
  constructor(what: string);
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
runtime uses it, and so does the kernel server for runs driven from other languages (`ottie kernel`).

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

### AiDeps

```ts
interface AiDeps extends ModelCallDeps {
  readonly step: FlowContext["step"];
}
```

### AuthoringConfig

The authoring allow-list (Threat Model T2): what `ottie snapshot` and `ottie try` may open, and what the MCP server
allows on top of its `--allow-origin` / `--allow-app` flags (#225). Default-deny: absent, nothing.

```ts
interface AuthoringConfig {
  /** Web origins the authoring tools may open, `http` or `https` (`https://portal.example.com`). */
  readonly allowOrigins?: readonly string[];
  /** Desktop apps they may launch, by name, bundle id, program or AppUserModelID. */
  readonly allowApps?: readonly string[];
}
```

### Classified

```ts
interface Classified<L extends string> {
  readonly label: L;
  readonly confidence: number;
}
```

### ClassifyOptions

```ts
interface ClassifyOptions<L extends string> extends AiStepOptions {
  /** The labels to choose from; the answer is always exactly one of them. */
  readonly labels: readonly [L, ...L[]];
}
```

### ClickAtOptions

Options for `clickAt()` (PH1-T07).

```ts
interface ClickAtOptions {
  readonly button?: MouseButton;
  readonly clickCount?: 1 | 2 | 3;
  readonly modifiers?: readonly KeyModifier[];
}
```

### CoordinateApi

Screenshots and actions at a point, for UIs with no usable accessibility tree (CAP-08, PH1-T07). Coordinates are
from the target's top-left corner: CSS pixels for a page, points for a window. Prefer locators wherever they work.

```ts
interface CoordinateApi {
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
```

### DesktopApp

An app launched by `desktop.launch` (or `ctx.desktop.launch`) in a run. Ottie only acts on apps it launched; it closes when the run ends.

```ts
interface DesktopApp extends CoordinateApi {
  readonly target: TargetDescriptor;
  locator(selector: string, options?: LocatorOptions): Locator;
  close(): Promise<void>;
}
```

### DesktopLaunchOptions

```ts
interface DesktopLaunchOptions extends LibraryOptions, LaunchOptions {}
```

### EnvironmentProfile

Per-environment profile in `ottie.config.json` (ADR-007 §2.5, PH1-T25).
Each environment chooses its providers, secrets backend, journal, and non-secret settings.

```ts
interface EnvironmentProfile {
  /** Journal path override for this environment (e.g. `.ottie/staging.db`). */
  readonly journal?: string;
  /** Plugins for this environment (replaces top-level `plugins` when given). */
  readonly plugins?: readonly OttiePluginSpec[];
  /** Secrets backend plugin for this environment (overrides default env secrets). */
  readonly secrets?: OttiePluginSpec;
  /** Non-secret settings for this environment (merged over top-level `settings`). */
  readonly settings?: Readonly<Record<string, unknown>>;
}
```

### Extracted

```ts
interface Extracted<T> {
  readonly data: T;
  /** The model's own estimate, 0 to 1, that the answer is right. */
  readonly confidence: number;
}
```

### ExtractOptions

```ts
interface ExtractOptions<S extends z.ZodType> extends AiStepOptions {
  /** The shape of the answer. Its input type is what the model is asked for; the step returns its output type. */
  readonly schema: S;
}
```

### FlowAi

What a flow's `ctx.ai` offers.

```ts
interface FlowAi {
  /** Extracts data matching `schema` from `input`, in a journaled step named `name`. */
  extract<S extends z.ZodType>(name: string, options: ExtractOptions<S>): Promise<Extracted<z.output<S>>>;
  /** Picks one of `labels` for `input`, in a journaled step named `name`. */
  classify<const L extends string>(name: string, options: ClassifyOptions<L>): Promise<Classified<L>>;
}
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
  /**
   * AI steps (PH1-T17): `extract` and `classify`, each a journaled step making one model call through the project's
   * `llm` provider, counted in the run's `model_calls` and limited by its budget.
   */
  readonly ai: FlowAi;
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

### LocalRuntime

A self-contained local runtime created by `createLocalRuntime()`.
Call `dispose()` or declare with `await using` to close the journal and any loaded drivers.

```ts
interface LocalRuntime extends Runtime, AsyncDisposable {
  /** The underlying kernel, for inspecting loaded services/plugins or invoking activities. */
  readonly kernel: OttieKernel;
  /** Disposes the kernel, closing the SQLite journal and any loaded drivers. */
  dispose(): Promise<void>;
}
```

### LocalRuntimeOptions

```ts
interface LocalRuntimeOptions {
  /** Working directory for `ottie.config.json` and relative journal paths (default `process.cwd()`). */
  readonly cwd?: string;
  /** SQLite journal file path (default: active environment profile's `journal`, or `.ottie/journal.db`). */
  readonly journal?: string;
  /** Custom secret store (overrides default environment secrets). */
  readonly secrets?: SecretStoreProvider;
  /** Optional web and desktop drivers, loaded on first use by default. */
  readonly drivers?: {
    readonly web?: LocalDriverOption;
    readonly desktop?: LocalDriverOption;
  };
  /** Project name recorded on every run (default: `ottie.config.json` `name` or folder name). */
  readonly project?: string;
  /** Environment profile selected from `ottie.config.json` (default: config `environment` or `dev`). */
  readonly environment?: string;
  /** Write a trace bundle for every run, under `trace.dir`. */
  readonly trace?: TraceOptions;
  /** At most this many model calls per run (AI steps); default: `settings.modelCallBudget` in config, else 50. */
  readonly modelCallBudget?: number;
  /** Additional plugins to register on top of any plugins declared in `ottie.config.json`. */
  readonly plugins?: readonly DefinedPlugin[];
  /** Driver id for `ctx.web` (default `playwright`). */
  readonly webDriver?: string;
  /** Driver id for `ctx.desktop` (default `provider-agent-desktop`). */
  readonly desktopDriver?: string;
  /** Read `ottie.config.json` from `cwd` when present (default `true`). */
  readonly config?: boolean;
}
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

### ModelCallDeps

What one model call needs from its host: the TypeScript runtime, or the kernel serving the Python SDK.

```ts
interface ModelCallDeps {
  readonly services: ServiceLookup;
  readonly mask: (text: string) => string;
  readonly recordEvent: (event: RunEventInput) => Promise<unknown>;
  /** Model calls this run has made so far, over all its attempts. */
  readonly modelCalls: () => Promise<number>;
  readonly budget: number;
}
```

### OttieConfig

```ts
interface OttieConfig {
  /** The project name, recorded on every run (ADR-007 §2.4). */
  readonly name?: string;
  readonly journal?: string;
  /** The default environment for runs (`dev` when absent; `--env` or `environment` option overrides it). */
  readonly environment?: string;
  /** Plugins loaded into the kernel for `createLocalRuntime`, `ottie run` and `ottie dev` (PH0-T24). */
  readonly plugins?: readonly OttiePluginSpec[];
  /** Non-secret project settings (merged with the active environment profile's `settings`). */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Named environment profiles (`dev`, `staging`, `prod`, …) (ADR-007 §2.5, PH1-T25). */
  readonly environments?: Readonly<Record<string, EnvironmentProfile>>;
  /** The authoring allow-list for `ottie snapshot`, `ottie try` and the MCP server (#225). */
  readonly authoring?: AuthoringConfig;
}
```

### PackagePluginConfigEntry

```ts
interface PackagePluginConfigEntry {
  readonly package: string;
  readonly checksum?: string;
  readonly options?: Record<string, unknown>;
}
```

### ResolvedEnvironmentConfig

```ts
interface ResolvedEnvironmentConfig {
  readonly project: string;
  readonly environment: string;
  readonly journal: string;
  readonly plugins: readonly OttiePluginSpec[];
  readonly settings: Readonly<Record<string, unknown>>;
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
  readonly worker?: {
    readonly id: string;
    readonly host: string;
  };
  /** Write a trace bundle for every run, under `trace.dir` (PH1-T09). Off by default. */
  readonly trace?: TraceOptions;
  /**
   * At most this many model calls per run, over all its attempts (AI steps, PH1-T17). Default 50; `0` turns AI steps
   * off. A step that would go over fails with `ModelCallBudgetError` instead of spending.
   */
  readonly modelCallBudget?: number;
}
```

### StepFunctionOptions

Options for `step()`: today's `ctx.step` options, where each function also receives the step's arguments.

```ts
interface StepFunctionOptions<A extends readonly unknown[], T> {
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
```

### TargetScreenshotOptions

Options for `screenshot()` on a page or app (PH1-T07).

```ts
interface TargetScreenshotOptions {
  /** Only this region of the target, in its coordinates (CSS pixels for a page, points for a window). */
  readonly region?: Rect;
  /** Regions to paint over: rectangles in the target's coordinates, or elements (by their locator's bounds). */
  readonly mask?: readonly (Rect | Locator)[];
}
```

### TraceOptions

```ts
interface TraceOptions {
  /** Folder that holds one bundle per run, e.g. `.ottie/traces`. */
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

A page opened by `web.open` (or `ctx.web.open`) in a run. It closes when the run ends.

```ts
interface WebPage extends CoordinateApi {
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

### WorkflowOptions

Options for the function form, `workflow(id, fn, options)` (#228). All optional.

```ts
interface WorkflowOptions<I extends z.ZodType = z.ZodType> {
  /** The flow's version, recorded on every run (default `0.0.0`). */
  readonly version?: string;
  readonly description?: string;
  /** Zod schema for the input, validated before the run starts. Without one, any JSON input is accepted as is. */
  readonly input?: I;
}
```

## Types

### AiStepKind

```ts
type AiStepKind = "extract" | "classify";
```

### LocalDriverFactory

```ts
type LocalDriverFactory = (context: {
  readonly secretResolver: SecretStoreProvider;
}) => DriverProvider | Promise<DriverProvider>;
```

### LocalDriverOption

Configures an optional driver for `createLocalRuntime`:

- `true` (default): load the standard optional peer dependency on first use (`@ottie-ai/provider-playwright` or `@ottie-ai/provider-agent-desktop`).
- `false`: do not auto-load this driver.
- a `DriverProvider` instance or factory function receiving `{ secretResolver }`.

```ts
type LocalDriverOption = boolean | DriverProvider | LocalDriverFactory;
```

### OttiePluginSpec

A plugin entry in `ottie.config.json`:

- shorthand npm/workspace package name (e.g. `"@ottie-ai/provider-playwright"`),
- package object with optional checksum and options, or
- full ADR-003 `PluginConfigEntry` (in-process or stdio, pinned by version and SHA-256 checksum).

```ts
type OttiePluginSpec = string | PackagePluginConfigEntry | PluginConfigEntry;
```

### Step

A durable step: call it like the function it wraps, from inside a running workflow.

```ts
type Step<A extends readonly unknown[], T> = ((...args: A) => Promise<T>) & {
  /** The step's journal name. */
  readonly stepName: string;
};
```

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

### DEFAULT_JOURNAL_PATH

```ts
const DEFAULT_JOURNAL_PATH = ".ottie/journal.db";
```

### DEFAULT_MODEL_CALL_BUDGET

At most this many model calls per run, over all its attempts, unless the runtime says otherwise.

```ts
const DEFAULT_MODEL_CALL_BUDGET = 50;
```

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

### DRIVER_PACKAGES

First-party driver packages, by driver id, loaded on first use (they are optional peer dependencies).

```ts
const DRIVER_PACKAGES: Readonly<
  Record<
    string,
    {
      readonly module: string;
      readonly factory: string;
      readonly peer: string;
    }
  >
>;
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

| From                 | Names                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ottie-ai/journal`  | `Json`, `PauseResolution`, `RunFilter`, `RunInfo`, `RunOutcome`, `StepContext`, `journalExecutorPlugin`                                                                                                                                                                                                                                               |
| `@ottie-ai/locators` | `LocatorOptions`, `WaitForOptions`                                                                                                                                                                                                                                                                                                                    |
| `@ottie-ai/protocol` | `ACTION_PERFORM_EVENT`, `DefinedPlugin`, `PluginActionDispatchEvent`, `PluginActionEvent`, `PluginHookContext`, `PluginHooks`, `RunEvent`, `RunEventInput`, `RunEventSummary`, `RunIdentity`, `RunTrigger`, `SecretRef`, `TargetDescriptor`, `TextOrSecret`, `WaitForState`, `definePlugin`, `formatRunEventsJsonl`, `newRunId`, `summarizeRunEvents` |
| `zod`                | `z`                                                                                                                                                                                                                                                                                                                                                   |
