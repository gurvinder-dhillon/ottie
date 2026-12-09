# `@ottie-ai/pack-openapi`

APIs before UIs (`PH1-T12`, `CAP-25`): generates typed Ottie activities and TypeScript step helpers from OpenAPI 3.x specifications, reusing the flow's `secrets` service with zero third-party runtime dependencies.

## Usage

### 1. Register generated activities as a plugin

```ts
import { createOpenApiPlugin, loadOpenApiSpec } from "@ottie-ai/pack-openapi";

const spec = loadOpenApiSpec("./openapi/billing.json");

await kernel.registerPlugin(
  createOpenApiPlugin({
    namespace: "billing",
    spec,
    baseUrl: "https://api.billing.example",
    auth: { type: "bearer", secret: "BILLING_API_TOKEN" },
  }),
);
```

Inside a flow, as a step of your own (ADR-009) or with `ctx.step`:

```ts
const createInvoice = step(
  "create-invoice",
  (body: { invoiceNumber: string; amount: number }) => kernel.activities.run("billing.create-invoice", { body }),
  { idempotencyKey: (body) => body.invoiceNumber },
);
const created = await createInvoice({ invoiceNumber: "INV-1001", amount: 245 });

const same = await ctx.step("create-invoice", () =>
  kernel.activities.run("billing.create-invoice", {
    body: { invoiceNumber: "INV-1001", amount: 245 },
  }),
);
```

### 2. Generate checked-in TypeScript step wrappers

```ts
import { generateOpenApiStepsFile } from "@ottie-ai/pack-openapi";

generateOpenApiStepsFile("./openapi/billing.json", "./src/generated/billing-steps.ts", {
  namespace: "billing",
});
```

The generated module has one function-style step per operation, from `<namespace>Steps(activities, options)`. Each is named after its activity (`billing.create-invoice`), and GET and HEAD steps are read-only:

```ts
import { billingSteps } from "./generated/billing-steps.ts";

const billing = billingSteps(kernel.activities, {
  createInvoice: { idempotencyKey: (input) => input.body.invoiceNumber },
});

export default workflow("billing.sync", async (input: { invoiceNumber: string; amount: number }) => {
  const created = await billing.createInvoice({ body: input });
  return (await billing.getInvoice({ path: { id: created.data.id } })).data.status;
});
```

`options` set any step's journal `name`, `key`, `check`, `idempotencyKey`, `retry` or `postCondition`; a step called more than once in a run needs a `key`. The module imports `step` from `@ottie-ai/sdk`. It also keeps the `ctx`-taking helpers, `createInvoiceStep(ctx, activities, input, stepName?, stepOpts?)`, and both journal the same.

## Security

- Auth credentials (`bearer`, `apiKey` in header or query, `basic`) are resolved at call time via the flow's `secrets` service (`ctx.services.get("secrets")`), never stored in config or code (Threat Model T1).
- Resolved secret values are scrubbed from error messages if an upstream API echoes them back.
- Read-only HTTP methods (`GET`, `HEAD`) are generated with `{ readOnly: true }` in TypeScript step wrappers so retries remain safe (ADR-004); other methods pause the run when interrupted unless you give the step a `check` or `idempotencyKey`.
