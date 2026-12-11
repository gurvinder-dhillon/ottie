# TypeScript patterns

All of these use `@ottie-ai/sdk`. Flows are `.ts` (or `.mjs`) files with a default export; `ottie run <file>` runs them.

## Several steps, each protected

```ts
import { step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const Input = z.object({ erp: z.string().url(), orderId: z.string() });

// Reading only: safe to run again after an interruption.
const readOrder = step(
  "read-order",
  async (page: WebPage, orderId: string) => {
    await page.locator("id=search").fill(orderId);
    await page.locator("role=button[name='Search']").click();
    return {
      customer: await page.locator("id=customer").textContent(),
      total: await page.locator("id=total").textContent(),
    };
  },
  { readOnly: true },
);

// Changes state: a check proves it was already done, so a resume never creates a second copy.
const createInvoice = step(
  "create-invoice",
  async (page: WebPage, orderId: string, order: { customer: string; total: string }) => {
    await page.locator("role=button[name='New invoice']").click();
    await page.locator("name=Customer").fill(order.customer);
    await page.locator("name=Amount").fill(order.total);
    await page.locator("role=button[name='Save']").click();
    await page.locator("id=invoice-saved").waitFor();
    return orderId;
  },
  {
    check: async (page, orderId) =>
      (await page.locator(`text=Invoice for ${orderId}`).count()) > 0 ? orderId : undefined,
    postCondition: (_result, page) => page.locator("id=invoice-saved").isVisible(),
  },
);

export default workflow(
  "erp.copy-order",
  async (input) => {
    const page = await web.open(input.erp);
    const order = await readOrder(page, input.orderId);
    return createInvoice(page, input.orderId, order);
  },
  { input: Input },
);
```

The workflow function reads as the script; each step is declared once, with its protection beside it, and can be reused by other flows. Step arguments are not journaled: on resume, a completed step returns its recorded result whatever it is passed, so keep the flow deterministic up to each step.

## The same step in a loop: give it a `key`

A step's name is unique in a run. When a step runs more than once (once per invoice, say), give it a `key` that tells the calls apart and is the same on every resume: an id from the data, never a loop index or a timestamp. Each call is journaled as `<name>:<key>`.

```ts
import { step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const Invoice = z.object({ id: z.string(), amount: z.number() });
type Invoice = z.output<typeof Invoice>;

const payInvoice = step(
  "pay-invoice",
  async (page: WebPage, invoice: Invoice) => {
    await page.locator("id=invoice").fill(invoice.id);
    await page.locator("id=amount").fill(invoice.amount.toFixed(2));
    await page.locator("role=button[name='Pay']").click();
    return page.locator("id=receipt").textContent();
  },
  { key: (_page, invoice) => invoice.id, retry: "never" },
);

export default workflow(
  "finance.pay-invoices",
  async (input) => {
    const page = await web.open(input.portal);
    const receipts: string[] = [];
    for (const invoice of input.invoices) receipts.push(await payInvoice(page, invoice));
    return receipts;
  },
  { input: z.object({ portal: z.string().url(), invoices: z.array(Invoice) }) },
);
```

## Desktop apps

```ts
import { desktop, step } from "@ottie-ai/sdk";
import type { DesktopApp } from "@ottie-ai/sdk";

const enterCustomer = step(
  "enter-customer",
  async (app: DesktopApp, customer: string) => {
    await app.locator("role=textbox[name='Customer']").fill(customer);
    await app.locator("role=button[name='Save']").click();
    return true;
  },
  { retry: "never" },
);

// in the workflow function:
const app = await desktop.launch("com.example.ERP"); // an app name or a bundle id; Ottie launches it, never attaches
await enterCustomer(app, input.customer);
```

- Ottie acts only on apps it launched, and closes them when the run ends.
- macOS and Linux (accessibility APIs); Windows is next. On macOS the terminal or agent running Ottie needs the Accessibility permission; on Linux it must run inside the desktop session with the AT-SPI bus. `ottie doctor` checks both.
- The same selectors work. Snapshot the app first (MCP `snapshot` with `app`) to see its roles and names.

## The run's context: `flowContext()`

Most flows never need it. `flowContext()` returns the running workflow's `ctx` (its `runId`, `ai`, `callFlow`), and `stepContext()`, inside a step body, returns the step's journal context (its `idempotencyKey`). Both throw outside a run.

## Child flows

`await flowContext().callFlow("pay-supplier", paySupplierFlow, { supplier, amount })` runs another flow as its own run, `<run id>/pay-supplier`. Once the child completes, a resume returns its journaled result.

## AI steps (only for judgement)

```ts
const { ai } = flowContext(); // in the workflow function, not inside a step
const invoice = await ai.extract("read-invoice", {
  input: emailText,
  schema: z.object({ number: z.string(), total: z.number() }),
});
const route = await ai.classify("route", { input: emailText, labels: ["invoice", "complaint", "other"] });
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

## The `workflow({ run(ctx) })` form

The same flow can be written with an explicit context, and the two forms mix in one flow (a `step()` works inside `run(ctx, input)`). You will meet it in older flows; keep a file in one style when you edit it.

```ts
export default workflow({
  id: "finance.submit-invoice",
  input: z.object({ portal: z.string().url(), invoice: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("id=api-key").fill(ctx.secrets.ref("PORTAL_API_KEY"));
        await page.locator("role=button[name='Submit invoice']").click();
        return page.locator("id=status").textContent();
      },
      { retry: "never", postCondition: (status) => status.includes(input.invoice) },
    );
  },
});
```

## Errors you will see

| Error                     | Meaning                                                       | Do                                                                            |
| ------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `ActionFailedError`       | the locator matched nothing in time, or more than one element | snapshot again; fix the selector                                              |
| `PostConditionError`      | the step ran, but its post-condition was false                | the action did not have the effect: look at the screen in the trace           |
| `InputValidationError`    | the input does not match the Zod schema                       | fix the input, or the schema                                                  |
| `DriverNotInstalledError` | no web or desktop driver plugin                               | `npm install @ottie-ai/provider-playwright` and add it to `ottie.config.json` |
| run `paused`              | an unprotected or `retry: "never"` step was interrupted       | a person decides; never re-run it blindly                                     |
| `NotInWorkflowError`      | a step or `flowContext()` was called outside a running flow   | call it from the workflow function, run by `ottie run` or a runtime           |
| `called twice in one run` | the same step ran again without a `key`                       | add `key: (…args) => <stable id>` to the step                                 |
