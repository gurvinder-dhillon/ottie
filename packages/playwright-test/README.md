# @ottie-ai/playwright-test

Use Ottie inside Playwright Test. The `ottie` fixture runs durable Ottie flows (web, and desktop when you load a desktop driver) from your existing Playwright tests:

```ts
import { expect, test } from "@ottie-ai/playwright-test";

test("plain Playwright and an Ottie flow", async ({ page, ottie }) => {
  await page.goto(url);
  const outcome = await ottie.run(myFlow, { invoice: "INV-1" });
  expect(outcome.status).toBe("completed");
});
```

- **Bound to the test's browser:** the fixture's Playwright driver uses the test's own `browser`.
- **Retries resume:** each test journals its run under a stable id (`ottie.runId`), so a Playwright retry **resumes** the run from its last completed step and never repeats a side effect.
- **Secrets by reference:** secrets come from environment variables through `secret(name)` (or `ctx.secrets.ref(name)`), and are typed by the driver.
- **Extensible:** `ottie.kernel` accepts more plugins, for example the agent-desktop driver for desktop steps.

The fixture is a thin layer over `@playwright/test`, which is a peer dependency (ADR-006 §11). `example/` is a sample project, run in CI by `src/example.test.ts`. The guide is in `docs/guides/from-playwright.md`.

Licence: Apache-2.0.
