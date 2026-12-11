# @ottie-ai/sdk

The Ottie TypeScript SDK. You write a flow as named steps, `step()`, each durable (ADR-004), called from a `workflow()`. Web, desktop and secrets are built in.

```ts
import { createLocalRuntime, newRunId, secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const submitToPortal = step(
  "submit-invoice",
  async (page: WebPage, invoice: string) => {
    await page.locator("id=invoice-number").fill(invoice);
    await page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET")); // the driver injects it
    await page.locator("role=button[name='Submit Invoice']").click();
    return invoice;
  },
  { postCondition: (_result, page) => page.locator("role=text[name='Invoice Submitted']").isVisible() },
);

export const submitInvoice = workflow(
  "finance.submit-invoice",
  async (input) => submitToPortal(await web.open(input.portal), input.invoice),
  { input: z.object({ portal: z.string().url(), invoice: z.string() }) },
);

await using runtime = await createLocalRuntime();
const outcome = await runtime.run(submitInvoice, { portal, invoice: "INV-1" }, { runId: newRunId() });
```

The explicit form, `workflow({ id, input, run(ctx, input) })` with `ctx.step(name, body, options)`, `ctx.web.open` and `ctx.secrets.ref`, is equivalent, and the two mix in one flow (ADR-009).

`createLocalRuntime()` loads `ottie.config.json` (plugins and environment profiles, when present), opens the SQLite journal (default `.ottie/journal.db`), registers environment secrets, and loads web and desktop drivers lazily on first use. For full manual control over a `OttieKernel` (custom hosts, plugins, or executors), use `createRuntime({ kernel })`.

- **One-file plugins:** place a default-exported `definePlugin()` in `.ottie/plugins/`; local runtime and CLI runs discover `.js`, `.mjs` and `.ts` files automatically. They are trusted code. On Node versions where TypeScript stripping is opt-in, `.ts` files need `--experimental-strip-types`. Python stdio plugins still use explicit, checksum-pinned config entries; ADR-006's broader `.py` auto-discovery remains a follow-up.
- **Action hooks:** plugins can guard or observe actions with `beforeAction`, `afterAction` and `onTargetNotFound`. `setup(ctx)` can also observe or wrap the `action.perform` event; a wrapper calls `next()` to continue the action.
- **Typed input:** the input is validated with Zod before anything runs or is journaled. A resumed run must have the same input.
- **Durable steps:** `step(name, fn, options)` (or `ctx.step(name, body, options)`) takes `check`, `idempotencyKey`, `postCondition`, `retry: "never"` and `readOnly`; with `step()`, each function option receives the step's arguments.
  - A step called more than once in a run needs `key: (...args) => id`, journaled as `<name>:<key>`.
  - `flowContext()` returns the run's `ctx` (`runId`, `ai`, `callFlow`); `stepContext()` the running step's journal context.
  - A step's result must be plain JSON, and TypeScript enforces it.
  - A false `postCondition` fails the step without journaling it, so a resume pauses instead of repeating.
- **Web and desktop:** `web.open(url)` and `desktop.launch(app)` (`ctx.web` / `ctx.desktop`) return targets with locators that wait automatically.
  - Locators **throw** `ActionFailedError` when an action fails.
  - Everything the flow opened or launched is closed when the run ends. Desktop flows only act on apps they launched.
- **Run identity:** every run records the project, environment, flow version, trigger and worker (ADR-007). They come from `createRuntime({ kernel, project, environment })`, `workflow({ version })` and `run(…, { runId, trigger })`. `newRunId()` gives ids unique across machines.
- **Waiting and reading text:** `locator.waitFor({ state, hasText, timeoutMs })` waits for an element to become `"visible"` (default), `"hidden"`, `"attached"`, or `"detached"`, optionally matching a substring or RegExp (`hasText`), with no hand-written polling loop. `locator.textContent()` reads an element's text from the snapshot and works for labels that have no interactive handle, such as macOS static text.
- **Child runs:** `ctx.callFlow(name, flow, input)` runs another flow as its own durable run (id `<run id>/<name>`) and returns its typed result.
  - A completed child never runs again.
  - A failed child throws `ChildRunFailedError`.
  - A paused child pauses the parent until `runtime.resolvePause(childRunId, …)`.
  - `runtime.children(runId)` lists a run's children (ADR-004 §12).
- **Healing (rungs 1 and 2):** `run(flow, input, { runId, lockfile: { flowPath } })` reads the flow's selector lockfile (ADR-005). When a selector breaks, Ottie finds the element again with no model call:
  - first by the fingerprint's other clues (automation id, name, label, anchors, path);
  - then by a structural diff against the last good layout (siblings, ancestors, position), accepted only on a clear lead over the runner-up.
  - A heal is used only in steps with a `postCondition`, and counts only if that check passes.
  - Heals are run events. Only `update: true`, for local development, writes the lockfile.
- **Traces:** `createRuntime({ trace: { dir } })` writes a trace bundle for each run. It holds events with the flow's code locations, UI tree diffs after each step, screenshots, and network metadata, all with secrets masked. See [Trace Bundle Format](../../docs/reference/trace-bundle.md).
- **Screenshots and coordinates (PH1-T07):** for UIs with no usable accessibility tree, a page or app also has `screenshot({ region, mask })`, `clickAt(x, y)` and `typeAt(x, y, text)`, in the target's coordinates (CSS pixels for a page, points for a window).
  - Fields a secret was typed into are always hidden in a screenshot; `mask` hides more (rectangles, or elements by their locator). A screenshot is refused if a secret was typed into a target whose driver cannot hide it.
  - Each coordinate action is a run event at its point, with the flow's line. On the desktop they need the driver's `headed: true` opt-in (physical input).
  - `locator.boundingBox()` gives an element's bounds in the same coordinates.
- **AI steps:** `ctx.ai.extract(name, { input, schema })` and `ctx.ai.classify(name, { input, labels })` make one model call each, through the project's `llm` provider (for example `@ottie-ai/llm-ai-sdk`).
  - The answer is validated against the Zod schema (or the labels) and comes with the model's confidence; `minConfidence` fails the step below a threshold.
  - Each is a journaled step, so a resumed run never pays for the call again.
  - Each call is a `model.called` event with tokens and cost, and a run makes at most `modelCallBudget` calls (default 50). See [AI steps and model providers](../../docs/guides/ai-steps.md).
- **Secrets:** `ctx.secrets.ref(name)` is an opaque reference. Only the driver sees the value, and secret values are masked in every error, journaled reason and run outcome (Threat Model T1).

## Library mode: no runtime

To type into one page or app from your own code (a script, a UiPath workflow, a LangGraph node), skip the kernel and journal:

```ts
import { desktop, secrets, web } from "@ottie-ai/sdk";

await using page = await web.open("https://portal.example.com"); // needs @ottie-ai/provider-playwright and playwright
await page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET")); // from the environment by default

await using app = await desktop.launch("com.example.Invoices"); // needs @ottie-ai/provider-agent-desktop
```

Nothing is journaled, so an interrupted call starts over. The browser or app closes when the handle is disposed. The driver packages are optional peer dependencies, loaded only when used. See the guide [Use Ottie as a library, and from UiPath](../../docs/guides/library-mode.md).

The full API reference is in [docs/reference/sdk.md](../../docs/reference/sdk.md). It is generated from this package by `pnpm docs:api`.

Licence: Apache-2.0.
