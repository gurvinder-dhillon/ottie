---
layout: home
title: "Ottie: open-source RPA your coding agent builds and maintains"

hero:
  name: "Ottie"
  text: "Open-source RPA your coding agent builds and maintains."
  tagline: "A code-first alternative to UiPath, Automation Anywhere and Power Automate. Your coding agent writes the bots as TypeScript or Python and fixes them when screens change; Ottie runs them deterministically, with zero model calls, no repeated steps and no per-bot licence."
  actions:
    - theme: brand
      text: Get started
      link: /getting-started/quickstart
    - theme: alt
      text: What is Ottie?
      link: /getting-started/introduction
    - theme: alt
      text: Use with your agent
      link: /agents/
    - theme: alt
      text: GitHub
      link: https://github.com/gurvinder-dhillon/ottie

features:
  - title: Written by your coding agent
    details: "Claude Code, Codex, Cursor and others author and repair flows through Ottie's MCP server and agent skills: they look at the real page or app, try a step, run the flow and read why it failed."
    link: /agents/
    linkText: Connect your agent
  - title: Deterministic, with zero model calls
    details: "A flow is code you review, and it runs the same way every time. On the happy path it makes no model calls, and every run reports model_calls so you can prove it."
  - title: Durable by default
    details: "Each step is journaled. Kill the process mid-run and run it again: completed steps return their recorded results, and nothing is submitted twice."
  - title: Web, desktop and APIs
    details: "Web through Playwright, desktop apps through accessibility APIs (macOS and Linux; Windows next), APIs from OpenAPI specs, plus documents, Excel and email: one flow, one locator syntax."
  - title: Self-healing, under review
    details: "When a selector breaks, Ottie finds the element again from the fingerprints it recorded, uses the heal only if the step's post-condition passes, and proposes the fix for review."
  - title: Secrets stay secret
    details: "A flow holds references, never values. The driver types the secret at the last moment, and it is masked in every log, error, journal entry and trace."
---

## The problem

Much of a business still runs through screens: ERPs, supplier portals, banking sites, desktop apps with no API. Teams automate them in one of two ways, and both hurt.

- **RPA suites** (UiPath, Automation Anywhere, Power Automate) lock automations in proprietary designers and file formats. They are hard to review, test and version, their selectors break whenever a screen changes, and licences are priced per bot.
- **AI computer-use agents** are flexible, but every run costs model calls, takes seconds per click, and may not do the same thing on run one thousand as on run one. That is hard to accept for invoices, payroll or anything audited.

## How Ottie solves it

Use AI where it is good, at **writing** the automation, and plain code where you need guarantees, at **running** it.

1. **Your coding agent writes a flow** as ordinary TypeScript or Python, against the real page or app, through Ottie's MCP server.
2. **You review it like any code:** a pull request, tests, version control.
3. **Ottie runs it deterministically:** durable steps, auto-waiting locators, secrets typed by the driver, a trace of every run. No model calls on the happy path.
4. **When the UI changes,** Ottie heals the selector from recorded fingerprints, uses the heal only if the step's post-condition still holds, and `ottie fix` turns it into a change you approve.

```ts
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const Input = z.object({ portal: z.string().url(), invoice: z.string(), amount: z.number() });
type Input = z.output<typeof Input>;

const submitInvoice = step(
  "submit-invoice",
  async (page: WebPage, input: Input) => {
    await page.locator("id=invoice-number").fill(input.invoice);
    await page.locator("id=amount").fill(input.amount.toFixed(2));
    await page.locator("id=api-key").fill(secret("PORTAL_API_KEY")); // never in code or logs
    await page.locator("role=button[name='Submit invoice']").click();
    return page.locator("id=status").textContent();
  },
  { retry: "never", postCondition: (status, _page, input) => status.includes(input.invoice) }, // never submitted twice
);

export default workflow(
  "finance.submit-invoice",
  async (input) => submitInvoice(await web.open(input.portal), input),
  { input: Input },
);
```

```bash
PORTAL_API_KEY=… ottie run flows/submit-invoice.ts --input '{"portal":"https://…","invoice":"INV-1","amount":250}'
# status: completed · model_calls: 0
```

## Start in five minutes

<div class="vp-doc">

- **[Quickstart](/getting-started/quickstart):** create a project, run a real flow on a bundled demo page, see its run and its trace.
- **[Introduction](/getting-started/introduction):** what Ottie is, how it works, and when to use it.
- **[Installation](/getting-started/installation):** Node.js, the CLI, the drivers, the Python SDK, and `ottie doctor`.

</div>

::: warning Pre-alpha
Ottie is not on npm or PyPI yet: the first alpha is being prepared. Desktop automation runs on macOS and Linux; Windows is next. Interfaces may still change.
:::
