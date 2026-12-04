# `@taskwright/pack-openapi`

APIs before UIs (`PH1-T12`, `CAP-25`): generates typed Taskwright activities and TypeScript step helpers from OpenAPI 3.x specifications, reusing the flow's `secrets` service with zero third-party runtime dependencies.

## Usage

### 1. Register generated activities as a plugin

```ts
import { createOpenApiPlugin, loadOpenApiSpec } from "@taskwright/pack-openapi";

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

Inside a flow:

```ts
const created = await ctx.step("create-invoice", () =>
  kernel.activities.run("billing.create-invoice", {
    body: { invoiceNumber: "INV-1001", amount: 245 },
  }),
);
```

### 2. Generate checked-in TypeScript step wrappers

```ts
import { generateOpenApiStepsFile } from "@taskwright/pack-openapi";

generateOpenApiStepsFile("./openapi/billing.json", "./src/generated/billing-steps.ts", {
  namespace: "billing",
});
```

## Security

- Auth credentials (`bearer`, `apiKey` in header or query, `basic`) are resolved at call time via the flow's `secrets` service (`ctx.services.get("secrets")`), never stored in config or code (Threat Model T1).
- Resolved secret values are scrubbed from error messages if an upstream API echoes them back.
- Read-only HTTP methods (`GET`, `HEAD`) are generated with `{ readOnly: true }` in TypeScript step wrappers so retries remain safe (ADR-004).
