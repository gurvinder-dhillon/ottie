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
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "finance.pay-supplier",
  input: z.object({ portal: z.string().url(), invoice: z.string(), amount: z.number().positive() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);

    await ctx.step(
      "sign-in",
      async () => {
        await page.locator("name=Email").fill("bot@example.com");
        await page.locator("name=Password").fill(ctx.secrets.ref("PORTAL_PASSWORD"));
        await page.locator("role=button[name='Sign in']").click();
        await page.locator("role=button[name='Sign out']").waitFor();
        return true;
      },
      { readOnly: true }, // signing in again does no harm
    );

    const found = await ctx.step(
      "find-invoice",
      async () => {
        await page.locator("name=Search invoices").fill(input.invoice);
        await page.locator("role=button[name='Search']").click();
        await page.locator("role=row[nth=1]").waitFor({ hasText: input.invoice });
        return page.locator("id=outstanding").textContent();
      },
      { readOnly: true },
    );

    return ctx.step(
      "pay",
      async () => {
        await page.locator("name=Amount").fill(input.amount.toFixed(2));
        await page.locator("role=button[name='Pay']").click();
        await page.locator("id=receipt").waitFor();
        return { outstanding: found, receipt: await page.locator("id=receipt").textContent() };
      },
      { retry: "never", postCondition: (result) => result.receipt.length > 0 }, // a payment is never repeated
    );
  },
});
```

A page opened with `ctx.web.open` closes when the run ends. `page.goto(url)` navigates it.

::: warning A resumed run opens a new page
Completed steps are not run again, so the page a later step finds is the one `ctx.web.open` just opened. Make each step reach its screen itself (navigate with `page.goto`), or put the steps that depend on each other's screen state into one step.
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
import { workflow, z } from "@ottie-ai/sdk";
import type { Page } from "playwright";

export default workflow({
  id: "reports.upload",
  input: z.object({ portal: z.string().url(), file: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step("upload", async () => {
      const raw = page.playwright<Page>();
      await raw.setInputFiles("#attachment", input.file);
      await raw.getByRole("button", { name: "Upload" }).click();
      await page.locator("id=upload-done").waitFor();
      return true;
    });
  },
});
```

The step is still journaled. Type secrets through Ottie's locators, never through the raw page: raw calls are neither masked nor recorded as actions, and are not healed. Already have Playwright tests? See [From Playwright to Ottie](./from-playwright.md).

## Screenshots and clicks at a point

`page.screenshot()` returns a PNG; fields that received a secret are hidden, and `mask` hides more. For a canvas or a screen with no accessible elements, `page.clickAt(x, y)` and `page.typeAt(x, y, text)` act at a point. Prefer locators wherever they work.

## Next

- [Test your flows](./testing.md)
- [Fix a broken selector](./debugging.md)
