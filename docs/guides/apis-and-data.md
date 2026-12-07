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

Also: `listSheets`, `readRange`, `writeSheet`, `writeRange`, `readFormulas` and `setFormula`.

## Email

`@ottie-ai/pack-email` reads and sends over SMTP and IMAP, or Microsoft Graph:

```ts
import { readImapEmails } from "@ottie-ai/pack-email";
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "finance.inbox",
  input: z.object({ host: z.string(), user: z.string() }),
  async run(ctx, input) {
    return ctx.step(
      "read-inbox",
      async () => {
        const messages = await readImapEmails(
          { host: input.host, port: 993, secure: true, auth: { user: input.user, pass: process.env.IMAP_PASS ?? "" } },
          { unseenOnly: true, limit: 20 },
        );
        return messages.map((m) => ({ id: m.id, subject: m.subject ?? "" }));
      },
      { readOnly: true },
    );
  },
});
```

::: warning These credentials are not masked
Email helpers take the password itself, so your flow reads it from the environment, outside `ctx.secrets`. Ottie does not know it is a secret: never return it from a step, put it in an input or log it. Return only the fields you need from messages, since step results are journaled.
:::

## Typed API calls from OpenAPI

`@ottie-ai/pack-openapi` turns an OpenAPI 3 spec into activities. It resolves the API's token from Ottie's secrets and removes it from error messages.

Activities are run through the runtime's kernel, so today you use them from a program that creates the runtime, not from a flow started with `ottie run`:

```ts
import { createOpenApiPlugin, loadOpenApiSpec } from "@ottie-ai/pack-openapi";
import { createLocalRuntime, newRunId, workflow, z } from "@ottie-ai/sdk";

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

const createInvoice = workflow({
  id: "billing.create-invoice",
  input: z.object({ number: z.string(), amount: z.number() }),
  async run(ctx, input) {
    return ctx.step(
      "create",
      async () => {
        const response = await runtime.kernel.activities.run<{ status: number }>("billing.create-invoice", {
          body: input,
        });
        return response.status;
      },
      { retry: "never" },
    );
  },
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
