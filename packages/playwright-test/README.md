# @taskwright/playwright-test

Use Taskwright inside Playwright Test. The `taskwright` fixture runs durable Taskwright flows (web, and desktop when you load a desktop driver) from your existing Playwright tests:

```ts
import { expect, test } from "@taskwright/playwright-test";

test("plain Playwright and a Taskwright flow", async ({ page, taskwright }) => {
  await page.goto(url);
  const outcome = await taskwright.run(myFlow, { invoice: "INV-1" });
  expect(outcome.status).toBe("completed");
});
```

- **Bound to the test's browser:** the fixture's Playwright driver uses the test's own `browser`.
- **Retries resume:** each test journals its run under a stable id (`taskwright.runId`), so a Playwright retry **resumes** the run from its last completed step and never repeats a side effect.
- **Secrets by reference:** secrets come from environment variables through `ctx.secrets.ref(name)`, and are typed by the driver.
- **Extensible:** `taskwright.kernel` accepts more plugins, for example the agent-desktop driver for desktop steps.

The fixture is a thin layer over `@playwright/test`, which is a peer dependency (ADR-006 §11). `example/` is a sample project, run in CI by `src/example.test.ts`. The guide is in `docs/guides/from-playwright.md`.

Licence: Apache-2.0.
