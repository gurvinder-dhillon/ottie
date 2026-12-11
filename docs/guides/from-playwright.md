---
title: "From Playwright to Ottie"
---

<Badge type="info" text="Guide" /> <Badge type="tip" text="PH1-T33" />

# From Playwright to Ottie

If you already write Playwright scripts or Playwright tests, you can keep that code. Ottie runs it inside durable steps, and adds what browser scripts alone don't give you:

- runs that survive a crash;
- desktop apps alongside the browser;
- secrets the code never sees;
- run identity and events;
- self-healing (Phase 1);
- authoring by coding agents through MCP.

## What stays the same, and what Ottie adds

| | Playwright | Ottie |
| --- | --- | --- |
| Browser automation | ✅ Playwright | ✅ the same Playwright, as the web driver |
| Selectors and auto-wait | ✅ | ✅ Playwright's own locators on the web (PH1-T30); one syntax for web **and desktop** |
| Crash or redeploy mid-run | starts over | **resumes** from the last completed step; a submitted form is never submitted twice (ADR-004) |
| Desktop apps (macOS now, Windows and Linux next) | ❌ | ✅ the same locator API |
| Secrets | values in your code or env, visible to the script | **references** only: the driver types the value, which is masked in every log, event and artifact |
| Who ran what, where | ❌ | run identity (project, environment, flow version, trigger, worker) and structured events |
| Authoring | you write the code | a coding agent writes it through the authoring MCP server, and you review it |

## 1. Existing Playwright code, inside a durable step

`page.playwright()` gives a step the raw Playwright `Page`, so a Playwright snippet runs unchanged. The step's result is journaled: after a crash the run resumes, and the step is **replayed from the journal, not run again**.

```ts
import type { Page } from "playwright";
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const submitToPortal = step(
  "submit-invoice",
  async (page: WebPage, invoice: string) => {
    const pw = page.playwright<Page>(); // your existing Playwright code, unchanged
    await pw.fill("#invoice-number", invoice);
    await page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET")); // secrets: by reference
    await pw.getByRole("button", { name: "Submit Invoice" }).click();
    return pw.getByTestId("submission-status").textContent();
  },
  { retry: "never" }, // a submit that was interrupted pauses for a person instead of repeating
);

export const submitInvoice = workflow(
  "finance.submit-invoice",
  async (input) => submitToPortal(await web.open(input.portal), input.invoice),
  { input: z.object({ portal: z.string().url(), invoice: z.string() }) },
);
```

Use the raw page for anything Playwright does. Type secrets through an Ottie locator, as shown, so the raw page and your code never see them.

## 2. Ottie inside Playwright Test

`@ottie-ai/playwright-test` adds a `ottie` fixture to Playwright Test. It's bound to the test's own browser, and it journals each test's run under a stable id. So **a Playwright retry resumes the run** from its last completed step, instead of repeating side effects.

```ts
import { expect, test } from "@ottie-ai/playwright-test";
import { submitInvoice } from "./flows.js";

test("plain Playwright and a durable Ottie flow in one test", async ({ page, ottie }) => {
  await page.goto(portalUrl); // plain Playwright, unchanged
  await expect(page.getByRole("heading", { name: "Invoice Portal" })).toBeVisible();

  const outcome = await ottie.run(submitInvoice, { portal: portalUrl, invoice: "INV-1" });
  expect(outcome.status).toBe("completed");
});
```

For desktop steps in the same test, load the agent-desktop driver into `ottie.kernel`. A working sample project is in `packages/playwright-test/example`, and CI runs it.

## 3. Migrating a script, step by step

1. **Wrap the script in a `workflow()`** with a Zod input, in place of the script's arguments or environment variables.
2. **Split it into named `step()`s** at points where a crash should resume: one step per form submission or other side effect, named after what it does. A step that runs once per item in a loop needs a `key` (the item's id).
3. **Protect state-changing steps:**
   - with `check` if the target can be queried ("is it already submitted?");
   - with an `idempotencyKey` if the target deduplicates;
   - otherwise with `retry: "never"`, so an interrupted step pauses for a person.
4. **Replace secret values with `secret("NAME")`,** typed through an Ottie locator.
5. **Keep Playwright code** inside steps through `page.playwright()`. Move it to Ottie locators only where you want desktop parity, self-healing or agent authoring.
6. **Run it with `ottie run`**, or with `@ottie-ai/playwright-test` from your existing test suite.
