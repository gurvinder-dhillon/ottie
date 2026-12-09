---
title: "APIs, documents, Excel and email"
---

# APIs, documents, Excel and email

Not everything has to go through a screen. When a system has an API, or the work is in a spreadsheet, a PDF or a mailbox, use an activity pack inside the same flow.

::: tip You will learn

- how to read and write spreadsheets and email in a step;
- how to call a typed API from an OpenAPI spec, with a secret;
- how to read PDFs and Office files.
  :::

## Excel

```bash
npm install @ottie-ai/pack-excel
```

Each activity of the pack is also a step ([function-style steps](../architecture/adr/ADR-009-function-style-steps.md)): `excel.readRange(input)` is one journaled step named after its activity, `excel.read-range`.

```ts
import { excel } from "@ottie-ai/pack-excel/steps";
import { workflow, z } from "@ottie-ai/sdk";

export default workflow(
  "finance.collect-invoices",
  async (input) => {
    const { rows } = await excel.readRange({ filePath: input.source, sheet: "Invoices", range: "A2:A50" });
    const numbers = rows.map(([invoice]) => [String(invoice)]);
    await excel.appendRows({ filePath: input.report, sheet: "Summary", rows: numbers });
    return numbers.length;
  },
  { input: z.object({ source: z.string(), report: z.string() }) },
);
```

Reads are read-only steps, so they run again after an interruption. Writes keep the safe default: an interrupted write pauses the run, so rows are never appended twice. `excelSteps({ appendRows: { name, key, check } })` renames a step, gives one that runs in a loop a `key`, or declares how it may be retried.

Also: `listSheets`, `readSheet`, `writeSheet`, `writeRange`, `readFormulas` and `setFormula`. The same functions without steps (`readSheet(path, options)`, `appendRows(path, options)`, …) come from `@ottie-ai/pack-excel`. Call them inside your own step when you want to journal only part of a result, as the email example below does.

::: details The same flow with `ctx.step`

```ts
import { appendRows, readSheet } from "@ottie-ai/pack-excel";
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "finance.collect-invoices",
  input: z.object({ source: z.string(), report: z.string() }),
  async run(ctx, input) {
    const numbers = await ctx.step(
      "read",
      async () => {
        const rows = await readSheet(input.source, { sheet: "Invoices" });
        return rows.map((row) => String(row["Invoice"]));
      },
      { readOnly: true },
    );
    await ctx.step(
      "record",
      async () => {
        await appendRows(input.report, { sheet: "Summary", rows: numbers.map((n) => [n]) });
        return numbers.length;
      },
      { retry: "never" }, // appending twice would duplicate rows
    );
    return numbers.length;
  },
});
```

:::

## Email

`@ottie-ai/pack-email` reads and sends over SMTP and IMAP, or Microsoft Graph. Its activities are steps too (`email.graphRead`, `email.smtpSend`, `email.imapMarkRead`, …). A step journals its whole result, and messages can be large, so this flow reads in its own step and keeps only the fields it needs:

```ts
import { readImapEmails } from "@ottie-ai/pack-email";
import type { ImapConfig } from "@ottie-ai/pack-email";
import { email } from "@ottie-ai/pack-email/steps";
import { step, workflow, z } from "@ottie-ai/sdk";

const readInbox = step(
  "read-inbox",
  async (config: ImapConfig) => {
    const messages = await readImapEmails(config, { unseenOnly: true, limit: 20 });
    return messages.map((m) => ({ id: m.id, subject: m.subject }));
  },
  { readOnly: true },
);

export default workflow(
  "finance.inbox",
  async (input) => {
    const config = {
      host: input.host,
      port: 993,
      secure: true,
      auth: { user: input.user, pass: process.env.IMAP_PASS ?? "" },
    };
    const messages = await readInbox(config);
    for (const m of messages) await email.imapMarkRead({ config, uid: m.id }); // journaled as email.imap-mark-read:<uid>
    return messages;
  },
  { input: z.object({ host: z.string(), user: z.string() }) },
);
```

The mark-read steps are keyed by message, so a loop needs nothing more. A send in a loop needs a key: `emailSteps({ smtpSend: { key: (input) => String(input.message.to) } })`.

::: warning These credentials are not masked
Email helpers take the password itself, so your flow reads it from the environment, outside Ottie's secrets. Ottie does not know it is a secret: never return it from a step, put it in an input or log it. A step's arguments are not journaled, but its result is, so return only the fields you need from messages.
:::

## Typed API calls from OpenAPI

`@ottie-ai/pack-openapi` turns an OpenAPI 3 spec into activities. It resolves the API's token from Ottie's secrets and removes it from error messages.

Activities are run through the runtime's kernel, so today you use them from a program that creates the runtime, not from a flow started with `ottie run`:

```ts
import { createOpenApiPlugin, loadOpenApiSpec } from "@ottie-ai/pack-openapi";
import { createLocalRuntime, newRunId, step, workflow, z } from "@ottie-ai/sdk";

const runtime = await createLocalRuntime({
  plugins: [
    createOpenApiPlugin({
      namespace: "billing",
      spec: loadOpenApiSpec("openapi/billing.json"),
      baseUrl: "https://api.billing.example",
      auth: { type: "bearer", secret: "BILLING_API_TOKEN" },
    }),
  ],
});

const create = step(
  "create",
  async (invoice: { number: string; amount: number }) => {
    const response = await runtime.kernel.activities.run<{ status: number }>("billing.create-invoice", {
      body: invoice,
    });
    return response.status;
  },
  { retry: "never" },
);

const createInvoice = workflow("billing.create-invoice", (input) => create(input), {
  input: z.object({ number: z.string(), amount: z.number() }),
});

try {
  console.log(await runtime.run(createInvoice, { number: "INV-1", amount: 245 }, { runId: newRunId() }));
} finally {
  await runtime.dispose();
}
```

An operation's id becomes the activity name: `createInvoice` in namespace `billing` is `billing.create-invoice`.

`generateOpenApiStepsFile("openapi/billing.json", "src/billing-steps.ts", { namespace: "billing" })` writes typed steps you can check in. `billingSteps(activities, options)` returns one step per operation, named after its activity; GET and HEAD steps are read-only, and `options` give a step a `key`, `check` or `idempotencyKey`:

```ts
// In the program above, with billingSteps imported from the generated src/billing-steps.ts:
const billing = billingSteps(runtime.kernel.activities, {
  createInvoice: { idempotencyKey: (input) => input.body.invoiceNumber },
});
const created = await billing.createInvoice({ body: { invoiceNumber: "INV-1", amount: 245 } });
```

The generated module also keeps the `ctx`-taking helpers (`createInvoiceStep(ctx, activities, input)`).

## PDFs and Office files

`@ottie-ai/documents-liteparse` parses PDFs and images on your machine; `@ottie-ai/pack-documents` adds the activities `pdf.parse`, `pdf.toMarkdown`, `pdf.needsOcr` and `pdf.screenshot`. Office files also need LibreOffice. Like OpenAPI activities, they are run through the runtime's kernel:

```ts
import { createPlugin as liteparse } from "@ottie-ai/documents-liteparse";
import { createPlugin as documents } from "@ottie-ai/pack-documents";
import { createLocalRuntime } from "@ottie-ai/sdk";

const runtime = await createLocalRuntime({ plugins: [liteparse(), documents()] });
try {
  const result = await runtime.kernel.activities.run<{ markdown: string }>("pdf.toMarkdown", { path: "invoice.pdf" });
  console.log(result.markdown);
} finally {
  await runtime.dispose();
}
```

## Understanding free text

When a step needs judgement, such as pulling fields out of an email, use [AI steps](./ai-steps.md). They are journaled, counted and limited.
