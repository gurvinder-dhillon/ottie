---
title: "Automate a website"
---

# Automate a website

Ottie drives websites with [Playwright](https://playwright.dev) underneath, behind one locator language that also works for desktop apps.

::: tip You will learn

- how to write a web flow with several steps, each safe to retry;
- how to wait without sleeps, and pick selectors that last;
- how to use raw Playwright, and take screenshots, when you need them.
  :::

## Set up

```bash
npm install @ottie-ai/sdk @ottie-ai/provider-playwright
npx playwright install chromium
```

List the driver in `ottie.config.json` (`ottie init` does this):

```json
{ "plugins": ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright"] }
```

## A flow with several steps

Split a process into steps at the points where you would not want to start again. Each step says how it may be retried.

```ts
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const signIn = step(
  "sign-in",
  async (page: WebPage) => {
    await page.locator("name=Email").fill("bot@example.com");
    await page.locator("name=Password").fill(secret("PORTAL_PASSWORD"));
    await page.locator("role=button[name='Sign in']").click();
    await page.locator("role=button[name='Sign out']").waitFor();
    return true;
  },
  { readOnly: true }, // signing in again does no harm
);

const findInvoice = step(
  "find-invoice",
  async (page: WebPage, invoice: string) => {
    await page.locator("name=Search invoices").fill(invoice);
    await page.locator("role=button[name='Search']").click();
    await page.locator("role=row[nth=1]").waitFor({ hasText: invoice });
    return page.locator("id=outstanding").textContent();
  },
  { readOnly: true },
);

const payInvoice = step(
  "pay-invoice",
  async (page: WebPage, amount: number) => {
    await page.locator("name=Amount").fill(amount.toFixed(2));
    await page.locator("role=button[name='Pay']").click();
    await page.locator("id=receipt").waitFor();
    return page.locator("id=receipt").textContent();
  },
  { retry: "never", postCondition: (receipt) => receipt.length > 0 }, // a payment is never repeated
);

export default workflow(
  "finance.pay-supplier",
  async (input) => {
    const page = await web.open(input.portal);
    await signIn(page);
    const outstanding = await findInvoice(page, input.invoice);
    return { outstanding, receipt: await payInvoice(page, input.amount) };
  },
  { input: z.object({ portal: z.string().url(), invoice: z.string(), amount: z.number().positive() }) },
);
```

The workflow function reads as the process; each step is declared once, named after what it does, with its protection beside it. The same flow can be written as `workflow({ id, input, run(ctx, input) })` with `ctx.step(...)` and `ctx.web.open(...)`: the two forms are equivalent ([Flows and steps](../concepts/flows-and-steps.md)).

A page opened with `web.open` inside a run closes when the run ends. `page.goto(url)` navigates it.

::: warning A resumed run opens a new page
Completed steps are not run again, so the page a later step finds is the one `web.open` just opened. Make each step reach its screen itself (navigate with `page.goto`), or put the steps that depend on each other's screen state into one step.
:::

## Waiting

Actions already wait until their element is there and ready, so a flow needs no sleeps. When you need to wait for a result, say what you are waiting for:

```ts
await page.locator("id=status").waitFor({ hasText: "Paid" });
await page.locator("role=dialog[name='Saving']").waitFor({ state: "hidden" });
```

`isVisible()` and `count()` answer immediately, which suits `check` and `postCondition`.

## Selectors that last

Prefer ids, then role and accessible name. Scope with `>>` rather than counting positions. The whole language is in [Pages, apps and locators](../concepts/targets-and-locators.md).

## Raw Playwright

For something Ottie's locators do not cover (file uploads, downloads, frames, network waits), use the Playwright `Page` inside a step:

```ts
import { step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";
import type { Page } from "playwright";

const uploadReport = step("upload-report", async (page: WebPage, file: string) => {
  const raw = page.playwright<Page>();
  await raw.setInputFiles("#attachment", file);
  await raw.getByRole("button", { name: "Upload" }).click();
  await page.locator("id=upload-done").waitFor();
  return true;
});

export default workflow(
  "reports.upload",
  async (input) => uploadReport(await web.open(input.portal), input.file),
  { input: z.object({ portal: z.string().url(), file: z.string() }) },
);
```

The step is still journaled. Type secrets through Ottie's locators, never through the raw page: raw calls are neither masked nor recorded as actions, and are not healed. Already have Playwright tests? See [From Playwright to Ottie](./from-playwright.md).

## Screenshots and clicks at a point

`page.screenshot()` returns a PNG; fields that received a secret are hidden, and `mask` hides more. For a canvas or a screen with no accessible elements, `page.clickAt(x, y)` and `page.typeAt(x, y, text)` act at a point. Prefer locators wherever they work.

## Next

- [Test your flows](./testing.md)
- [Fix a broken selector](./debugging.md)
