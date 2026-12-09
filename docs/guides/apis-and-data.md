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

The helpers can be called inside any step, in any flow:

```bash
npm install @ottie-ai/pack-excel
```

```ts
import { appendRows, readSheet } from "@ottie-ai/pack-excel";
import { step, workflow, z } from "@ottie-ai/sdk";

const readInvoiceNumbers = step(
  "read-invoice-numbers",
  async (source: string) => {
    const rows = await readSheet(source, { sheet: "Invoices" });
    return rows.map((row) => String(row["Invoice"]));
  },
  { readOnly: true },
);

const recordSummary = step(
  "record-summary",
  async (report: string, numbers: string[]) => {
    await appendRows(report, { sheet: "Summary", rows: numbers.map((n) => [n]) });
    return numbers.length;
  },
  { retry: "never" }, // appending twice would duplicate rows
);

export default workflow(
  "finance.collect-invoices",
  async (input) => recordSummary(input.report, await readInvoiceNumbers(input.source)),
  { input: z.object({ source: z.string(), report: z.string() }) },
);
```

Also: `listSheets`, `readRange`, `writeSheet`, `writeRange`, `readFormulas` and `setFormula`.

## Email

`@ottie-ai/pack-email` reads and sends over SMTP and IMAP, or Microsoft Graph:

```ts
import { readImapEmails } from "@ottie-ai/pack-email";
import { step, workflow, z } from "@ottie-ai/sdk";

const readInbox = step(
  "read-inbox",
  async (host: string, user: string) => {
    const messages = await readImapEmails(
      { host, port: 993, secure: true, auth: { user, pass: process.env.IMAP_PASS ?? "" } },
      { unseenOnly: true, limit: 20 },
    );
    return messages.map((m) => ({ id: m.id, subject: m.subject ?? "" }));
  },
  { readOnly: true },
);

export default workflow("finance.inbox", async (input) => readInbox(input.host, input.user), {
  input: z.object({ host: z.string(), user: z.string() }),
});
```

::: warning These credentials are not masked
Email helpers take the password itself, so your flow reads it from the environment, outside Ottie's secrets (`secret()`). Ottie does not know it is a secret: never return it from a step, put it in an input or log it. Return only the fields you need from messages, since step results are journaled.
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

const createInvoiceViaApi = step(
  "create-invoice",
  async (invoice: { number: string; amount: number }) => {
    const response = await runtime.kernel.activities.run<{ status: number }>("billing.create-invoice", {
      body: invoice,
    });
    return response.status;
  },
  { retry: "never" },
);

const createInvoice = workflow("billing.create-invoice", async (input) => createInvoiceViaApi(input), {
  input: z.object({ number: z.string(), amount: z.number() }),
});

try {
  console.log(await runtime.run(createInvoice, { number: "INV-1", amount: 245 }, { runId: newRunId() }));
} finally {
  await runtime.dispose();
}
```

An operation's id becomes the activity name: `createInvoice` in namespace `billing` is `billing.create-invoice`. `generateOpenApiStepsFile` writes typed step helpers you can check in.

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
