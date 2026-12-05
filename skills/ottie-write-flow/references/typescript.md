# TypeScript patterns

All of these use `@ottie-ai/sdk`. Flows are `.ts` (or `.mjs`) files with a default export; `ottie run <file>` runs them.

## Several steps, each protected

```ts
export default workflow({
  id: "erp.copy-order",
  input: z.object({ erp: z.string().url(), orderId: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.erp);

    // Reading only: safe to run again after an interruption.
    const order = await ctx.step(
      "read-order",
      async () => {
        await page.locator("id=search").fill(input.orderId);
        await page.locator("role=button[name='Search']").click();
        return {
          customer: await page.locator("id=customer").textContent(),
          total: await page.locator("id=total").textContent(),
        };
      },
      { readOnly: true },
    );

    // Changes state: a check proves it was already done, so a resume never creates a second copy.
    return ctx.step(
      "create-invoice",
      async () => {
        await page.locator("role=button[name='New invoice']").click();
        await page.locator("name=Customer").fill(order.customer);
        await page.locator("name=Amount").fill(order.total);
        await page.locator("role=button[name='Save']").click();
        await page.locator("id=invoice-saved").waitFor();
        return input.orderId;
      },
      {
        check: async () =>
          (await page.locator(`text=Invoice for ${input.orderId}`).count()) > 0 ? input.orderId : undefined,
        postCondition: async () => page.locator("id=invoice-saved").isVisible(),
      },
    );
  },
});
```

## Desktop apps

```ts
const app = await ctx.desktop.launch("com.example.ERP"); // an app name or a bundle id; Ottie launches it, never attaches
await ctx.step(
  "enter",
  async () => {
    await app.locator("role=textbox[name='Customer']").fill(input.customer);
    await app.locator("role=button[name='Save']").click();
    return true;
  },
  { retry: "never" },
);
```

- Ottie acts only on apps it launched, and closes them when the run ends.
- macOS today (accessibility APIs). The terminal or agent running Ottie needs the Accessibility permission. `ottie doctor` checks it.
- The same selectors work. Snapshot the app first (MCP `snapshot` with `app`) to see its roles and names.

## Child flows

`await ctx.callFlow("pay-supplier", paySupplierFlow, { supplier, amount })` runs another flow as its own run, `<run id>/pay-supplier`. Once the child completes, a resume returns its journaled result.

## AI steps (only for judgement)

```ts
const invoice = await ctx.ai.extract("read-invoice", {
  input: emailText,
  schema: z.object({ number: z.string(), total: z.number() }),
});
const route = await ctx.ai.classify("route", { input: emailText, labels: ["invoice", "complaint", "other"] });
```

- Each is a journaled step: one model call through the project's `llm` plugin, counted in `model_calls` and limited by `settings.modelCallBudget`.
- A resumed run never pays for the call again.
- The project needs a model provider plugin. Without one, the step fails with `AiProviderMissingError`.

## Testing

The project's `test/` folder has examples. The pattern:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalRuntime, newRunId } from "@ottie-ai/sdk";
import flow from "../flows/my-flow.ts";

test("runs, and a replay does not repeat it", async () => {
  const runtime = await createLocalRuntime({ journal: ".ottie/test-journal.db" });
  try {
    const runId = newRunId();
    const first = await runtime.run(flow, { invoice: "INV-1" }, { runId });
    assert.equal(first.status, "completed");
    const again = await runtime.run(flow, { invoice: "INV-1" }, { runId }); // replayed from the journal, not run again
    assert.equal(again.status === "completed" && again.resumed, true);
  } finally {
    await runtime.dispose(); // `await using` needs a newer Node than 22
  }
});
```

To test without a browser: record a trace (`ottie run … --trace`), then `ottie test flows/my-flow.ts --snapshot <trace-dir> --input '…'`.

## Errors you will see

| Error                     | Meaning                                                       | Do                                                                            |
| ------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `ActionFailedError`       | the locator matched nothing in time, or more than one element | snapshot again; fix the selector                                              |
| `PostConditionError`      | the step ran, but its post-condition was false                | the action did not have the effect: look at the screen in the trace           |
| `InputValidationError`    | the input does not match the Zod schema                       | fix the input, or the schema                                                  |
| `DriverNotInstalledError` | no web or desktop driver plugin                               | `npm install @ottie-ai/provider-playwright` and add it to `ottie.config.json` |
| run `paused`              | an unprotected or `retry: "never"` step was interrupted       | a person decides; never re-run it blindly                                     |
