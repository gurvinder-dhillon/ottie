---
title: "ADR-009: Function-Style Steps and Workflows"
---

<Badge type="info" text="ADR-009" /> <Badge type="tip" text="Status: Accepted (2026-12-08)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Keeps ADR-004 semantics · Linked: #228" />

# ADR-009: Function-Style Steps and Workflows

## 1. Context

On 2026-12-07 the maintainer asked why Ottie flow code can't read as cleanly as the [Vercel Workflow SDK](https://workflow-sdk.dev/)'s, and said clean reading should be a priority. A Workflow SDK flow is an ordinary-looking async function marked `"use workflow"`, and it calls other functions marked `"use step"`. There is no context object, and a step is a named function you can reuse.

Workflow gets that look from **directives plus a build-time transform** (a Vite/Nitro plugin turns marked functions into durable ones). We cannot copy that part:

- It breaks Ottie's core promise: **a coding agent writes a `.ts` file, and plain Node runs it** (type stripping, no bundler, ADR-001). A compiler adds a build step, source maps, and a second meaning for code that looks ordinary.
- The Python SDK would turn into a different language. Python has no directives, and decorators can't rewrite how a function runs without import hooks.
- Traces, healing and lockfiles point at code locations (`file:line`). A transform puts generated code between the user's code and those locations.

Still, today's API is noisier than it needs to be:

| Noise                       | Today                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------- |
| Steps are anonymous         | `ctx.step("name", async () => { … }, opts)` inline, so you can't reuse or test a step |
| `ctx` is threaded           | `ctx.web`, `ctx.desktop`, `ctx.secrets.ref`, `ctx.step` throughout                    |
| Configuration comes first   | `id`, `version`, `description` and a Zod `input` before any code that does anything   |
| Options are far from intent | A step's `check` / `postCondition` sit after a long inline body                       |

DBOS Transact (`@DBOS.step()`, `DBOS.registerStep`) and pi-durable show the **library route**: steps are named plain functions, and the current run is found through `AsyncLocalStorage`. No compiler is involved.

## 2. Decision (proposed)

Add a function-style API to `@ottie-ai/sdk`, **beside** today's. `workflow({ id, input, run(ctx, input) })` and `ctx.step(...)` keep working unchanged, and the two styles mix in one flow.

1. **`step(name, fn, options?)`** returns an ordinary async function with the same parameters as `fn`. Each call is **one `ctx.step`**: the same journal entry, replay, `check`, `idempotencyKey`, `readOnly`, `retry: "never"` and `postCondition`. The safety options sit beside the function, and every option that is a function receives the step's arguments (`check: (page, input) => …`, `idempotencyKey: (invoice) => …`, `postCondition: (result, page, input) => …`).
2. **`workflow(id, fn, options?)`**, where `fn` takes only the input. `version` (default `0.0.0`), `description` and a Zod `input` are optional. Without a schema, any JSON input is accepted, and no input at all becomes `null`. The id stays required: it is the journal's and lockfile's identity, and it must not change when a variable is renamed.
3. **The current run is found through `AsyncLocalStorage`** (`node:async_hooks`, a Node built-in). The runtime enters it around every flow, both styles. The store is keyed on a global symbol, so two loaded copies of the SDK (the CLI's and a flow file's own) share it.
4. **`web.open`, `desktop.launch` and `secrets.ref` / `secret(name)` work in both modes.** Inside a run they use the run's drivers, so pages and apps are traced, closed when the run ends, and only ever launched by Ottie (AGENTS.md §7). Outside a run they keep their library-mode meaning (PH1-T35). Inside a run, library-only options (`headless`, `browser`, `driver`, `secrets`) are refused, because there the runtime has already chosen them.
5. **A step called outside a running workflow** throws `NotInWorkflowError`: `step "submit-to-portal" was called outside a running workflow …`. The error names the step.
6. **Repeated calls need a key.** Journal step names are unique per run (ADR-004), so a step called twice in one run fails with a hint. `step(name, fn, { key: (invoice) => invoice.id })` journals each call as `<name>:<key>`. We do not count calls automatically (`name#2`): a count depends on control flow, and a resume that takes a different branch would match the wrong journal entry.
7. **Escape hatches:** `flowContext()` returns today's `ctx` (for `runId`, `ai`, `callFlow`), and `stepContext()` returns the running step's journal context (its `idempotencyKey`).

### 2.1 Side by side: the Phase 0 exit flow

Both files are in `examples/hybrid-web-desktop/src/` and pass the same exit tests (section 5).

<table>
<tr><th>Today (<code>flow.ts</code>)</th><th>Proposed (<code>flow-steps.ts</code>)</th></tr>
<tr><td>

```ts
export const hybridInvoice = workflow({
  id: "phase0.hybrid-invoice",
  version: "1.0.0",
  description: "Submit an invoice …",
  input: z.object({ … }),
  async run(ctx, input) {
    const portal = await ctx.web.open(input.portal);

    const confirmation = await ctx.step(
      "submit-to-portal",
      async () => {
        await portal.locator("id=invoice-number").fill(input.invoice);
        await portal.locator("id=invoice-amount").fill(input.amount.toFixed(2));
        await portal.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await portal.locator("role=button[name='Submit Invoice']").click();
        const status = portal.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoice });
        return String(await status.read());
      },
      {
        check: async () => { /* fetch /api/submissions … */ },
        postCondition: () => portal.locator("id=submission-status").isVisible(),
      },
    );

    const recorded = await ctx.step(
      "checkpoint",
      () => confirmation.replace(/\s*\(.*\)$/, ""),
      { readOnly: true },
    );
    if (!input.desktop) return { portal: recorded, desktop: null };

    const app = await ctx.desktop.launch(input.desktopApp);
    const desktop = await ctx.step("enter-in-desktop-app", async () => {
      await app.locator("id=invoice-number").fill(input.invoice);
      // …
      await app.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
      // …
      return status.textContent();
    });
    return { portal: recorded, desktop };
  },
});
```

</td><td>

```ts
const submitToPortal = step(
  "submit-to-portal",
  async (portal: WebPage, input: Input) => {
    await portal.locator("id=invoice-number").fill(input.invoice);
    await portal.locator("id=invoice-amount").fill(input.amount.toFixed(2));
    await portal.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
    await portal.locator("role=button[name='Submit Invoice']").click();
    const status = portal.locator("id=submission-status");
    await status.waitFor({ hasText: input.invoice });
    return String(await status.read());
  },
  {
    check: (_portal, input) => findSubmission(input.portal, input.invoice),
    postCondition: (_result, portal) => portal.locator("id=submission-status").isVisible(),
  },
);

const checkpoint = step("checkpoint", (confirmation: string) => confirmation.replace(/\s*\(.*\)$/, ""), {
  readOnly: true,
});

const enterInDesktopApp = step("enter-in-desktop-app", async (app: DesktopApp, input: Input) => {
  await app.locator("id=invoice-number").fill(input.invoice);
  // …
  await app.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
  // …
  return status.textContent();
});

export const hybridInvoice = workflow(
  "phase0.hybrid-invoice",
  async (input) => {
    const portal = await web.open(input.portal);
    const recorded = await checkpoint(await submitToPortal(portal, input));
    if (!input.desktop) return { portal: recorded, desktop: null };

    const app = await desktop.launch(input.desktopApp);
    return { portal: recorded, desktop: await enterInDesktopApp(app, input) };
  },
  { version: "1.0.0", description: "Submit an invoice …", input: Input },
);
```

</td></tr>
</table>

The two files are about the same length. What changes is the shape. The workflow is a few lines you can read as a script, each step has a name you can find, reuse and test, there is one `ctx` (in a test seam) instead of eight, and each step's protection sits next to it.

A minimal flow, for comparison with the Workflow SDK's quickstart:

```ts
// Workflow SDK (compiled)                          // Ottie, proposed (plain Node)
async function sendEmail(to: string) {              const sendEmail = step("send-email", async (to: string) => {
  "use step";                                         …
  …                                                 }, { idempotencyKey: (to) => `welcome-${to}` });
}
export async function welcome(user: User) {         export const welcome = workflow("onboarding.welcome", async (user: User) => {
  "use workflow";                                     await sendEmail(user.email);
  await sendEmail(user.email);                      });
}
```

## 3. Semantics: what does not change

`step()` is a thin layer over `ctx.step`. It adds no journal logic.

- **ADR-004 holds exactly.** A completed call replays its journaled result. An interrupted read-only call runs again. `check` is probed before a retry. An `idempotencyKey` call runs again with the same key. An unprotected state-changing call that was interrupted **pauses** the run. `retry: "never"` pauses even with a check. A false `postCondition` fails the call without journaling it.
- **Step arguments are not journaled**, just as closures are not journaled today. On resume, a completed call returns its recorded result whatever it is passed. Flows must stay deterministic up to each step, which is today's rule.
- **One step at a time** (ADR-004 Phase 0): a step called from inside another step's body still fails, as nested `ctx.step` does.
- **Healing, traces and the lockfile** see the same step names. Trace code locations point at the line that **calls** the step, in the flow's own file, because `steps.ts` is marked SDK-internal.
- **Secrets** stay references: `secret("NAME")` in a run is `ctx.secrets.ref("NAME")`, and only the driver resolves the value.

## 4. Why no compiler

|                                       | Directives + transform (Workflow SDK)          | Library + `AsyncLocalStorage` (this ADR)        |
| ------------------------------------- | ---------------------------------------------- | ----------------------------------------------- |
| Agent writes `.ts`, `node` runs it    | No: needs the build plugin                     | Yes                                             |
| Python SDK                            | A different model (no directives)              | Same model: decorators + `contextvars`          |
| Code locations in traces and heals    | Through generated code and source maps         | The user's own lines                            |
| Step boundaries visible in the source | A string at the top of a function              | A `step("name", …)` call with its options       |
| Determinism enforced                  | By the runtime's sandboxing of workflow code   | By ADR-004's rules and the journal, as today    |
| New dependencies                      | A bundler plugin and its toolchain             | None (`node:async_hooks` is built in)           |
| Cost                                  | Steps need no name                             | Steps need a name; repeated calls need a `key`  |

The name is a feature, not just a cost. It is the step's journal and lockfile identity, and making it explicit keeps a refactor (renaming a function, moving a file) from orphaning a run's journal. A transform has to make up names from function names and file paths, which is the fragility ADR-005 avoids for selectors.

## 5. Evidence (prototype, #228)

- `packages/sdk-ts/src/steps.ts`: `step`, `flowContext`, `stepContext`, `NotInWorkflowError`. `workflow(id, fn, options)` is an overload in `workflow.ts`, and `web` / `desktop` / `secrets` / `secret` in `library.ts` are run-aware.
- `packages/sdk-ts/src/steps.test.ts` (8 tests): an end-to-end run with no `ctx` and its replay; the error outside a run; arguments reaching `check` / `idempotencyKey` / `postCondition`, and `retry: "never"`; repeated calls and `key`; `workflow(id, fn)` defaults and schema validation; mixing with `workflow({ run(ctx) })`; library-only options refused; two interleaved runs keeping their own context. Each test was seen to fail on a mutation of the code it covers.
- `packages/sdk-ts/src/steps.crash.test.ts`: the ADR-004 contract suite (`packages/journal/contract/crash-test.mjs`, **strict**) on the contract fixture written with `step()` (`contract/steps-runner.mjs`): 21 of 21 cases. It fails when `check` or `idempotencyKey` is not passed through.
- `examples/hybrid-web-desktop`: `flow-steps.ts` runs through the same exit checks as `flow.ts`. `web.exit.test.ts` covers zero model calls, SIGKILL and resume with no repeated side effect, no secret in any artifact, and `ottie run`. `heal-trace.exit.test.ts` covers healing `renamed-id` by name after the postCondition, the trace bundle with code locations in the flow's file, and no secret in the journal, lockfile or trace. `desktop.exit.test.ts` covers the hybrid web → macOS flow, run locally on a Mac under the desktop lock.

## 6. Python: the matching sketch (implementation is a follow-up)

Today: `@workflow(id=…)` decorates `def flow(ctx, data)`, and steps are `ctx.step("name", body, check=…)`. The proposal uses `contextvars.ContextVar` (the standard library's `AsyncLocalStorage`, which also works for `asyncio`):

```python
from ottie import desktop, secret, step, web, workflow

@step("submit-to-portal", check=lambda portal, data: find_submission(data["portal"], data["invoice"]),
      post_condition=lambda _result, portal, _data: portal.locator("id=submission-status").is_visible())
def submit_to_portal(portal, data):
    portal.locator("id=invoice-number").fill(data["invoice"])
    portal.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"))
    portal.locator("role=button[name='Submit Invoice']").click()
    return portal.locator("id=submission-status").read()

@step("checkpoint", read_only=True)
def checkpoint(confirmation: str) -> str:
    return re.sub(r"\s*\(.*\)$", "", confirmation)

@workflow("phase0.hybrid-invoice", version="1.0.0", input=HybridInput)
def hybrid_invoice(data):
    portal = web.open(data["portal"])
    return {"portal": checkpoint(submit_to_portal(portal, data))}
```

- `@step(name, *, read_only, retry, idempotency_key, check, post_condition, key)` wraps the function so that each call goes through the current run's `ctx.step`, found in a `ContextVar` that `Runtime.run` sets. Called outside a run, it raises `NotInWorkflowError` naming the step. `async def` steps work under `AsyncRuntime`.
- `@workflow` takes the id positionally, and the function takes only the input. The keyword form `@workflow(id=…)` with `def flow(ctx, data)` stays.
- `web`, `desktop` and `secret` become run-aware, as in TypeScript, and stay library mode outside a run.

## 7. What changes if this is accepted (not in the prototype PR)

- **`ottie init` and `npm create ottie` templates** (`packages/cli/src/commands/init.ts`, `packages/create-ottie/templates`): the generated flow uses `step()` and `workflow(id, fn)`. The examples generated from the templates (`examples/greetings-pack`, `examples/notes-driver`) follow through `pnpm check:templates`.
- **Skills** (`skills/ottie-write-flow`, `skills/ottie-fix-run`): the rules ("every state change is in a step and declares how it may be retried") stay. Only the code shape changes, and the skill should say to name steps after what they do and to give looped steps a `key`. Re-run the agent-authoring eval (`examples/hybrid-web-desktop/agent-eval`) on the new skill before switching.
- **Docs**: the quickstart, guides and `docs/architecture/plugin-and-sdk-design.md` lead with the new style, and today's style stays documented as equivalent. The API reference regenerates.
- **Python SDK**: section 6, behind its own issue, with this prototype's tests ported to `python/ottie/tests`.
- **Activity packs and generated code**: packs whose activities take `ctx` (`plugins/pack-excel`, `plugins/pack-email`) and the OpenAPI pack's code generator (`plugins/pack-openapi/src/codegen.ts`) gain the function style, so a pack's activity is itself a `step()`.
- **Deprecation**: none planned. `workflow({ run(ctx) })` remains, because it is useful where a flow wants everything explicit, and a codemod is unnecessary since the styles mix.

## 8. Alternatives considered

- **Directives plus our own transform** (`"use step"`): rejected, section 4.
- **TypeScript decorators on class methods** (DBOS style): they need classes, and decorators on plain functions do not exist in TypeScript. That is more ceremony than `step(name, fn)`.
- **Inferring step names from `fn.name`**: the name breaks under minification and when anonymous functions are passed, and renaming a function silently orphans the journal. Rejected; the name stays explicit.
- **Auto-numbering repeated calls**: rejected, decision 6.
- **Leaving `ctx` and only shortening it** (for example `ctx.step` with options first): it removes the least noise and keeps steps anonymous.

## 9. Consequences

- Flows read top-down as scripts. Steps are named, findable, reusable across flows, and their protection is declared next to them.
- The SDK gains a small module (`steps.ts`) and no dependencies. Library mode's `web`, `desktop` and `secrets` become context-aware, which needs a line in their docs.
- There are two equivalent styles to document until the templates and skills move. Mixing them is supported and tested.
- `AsyncLocalStorage` context is lost through callback APIs that do not propagate async context (rare in modern Node). A step called there fails loudly with `NotInWorkflowError`; it never acts outside the journal.

## 10. Acceptance (2026-12-08)

The maintainer accepted this decision on 2026-12-08, on two conditions: it must not change Ottie's core primitives, and it must make flows easier to read. Here is how the merged change meets each one:

- **Core primitives are unchanged.** Nothing changes in `@ottie-ai/protocol`, `@ottie-ai/core` or `@ottie-ai/journal`. The change is additive and stays inside `@ottie-ai/sdk`:
  - `steps.ts` is new and calls `ctx.step` with nothing extra.
  - `workflow()` gains overloads, and `workflow({ run(ctx) })` keeps working as before.
  - `runtime.ts` places the run in `AsyncLocalStorage`.
  - Library mode's `web`, `desktop` and `secrets` use the current run's drivers and secrets when called inside a run.
  - Section 3 still holds. The ADR-004 crash test and the Phase 0 exit suite pass on both styles (section 5).
- **Flows read better.** Compare the two versions in section 2: the workflow reads as a short script, and `ctx` goes from 8 uses to none.

The follow-ups in section 7 can now start. Each one is tracked as its own issue.
