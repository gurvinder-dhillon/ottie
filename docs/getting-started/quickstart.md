---
title: "Quickstart"
---

# Quickstart

In about five minutes you will create a project, run a real flow that fills and submits a web form (with a secret), see that it never submits twice, and open the trace of a run.

::: tip You will learn
- how to create an Ottie project, and what is in it;
- how to run a flow, and read its result;
- what makes a step durable, and how a secret stays secret;
- where runs and traces are kept.
:::

::: info Before you start
You need Node.js 22.18 or later and the Ottie CLI. The [install script](./installation.md#one-line-install-script) sets both up; `ottie doctor` checks the machine. Ottie is pre-alpha: until the first alpha is on npm, follow [From source](./installation.md#from-source) instead of `npm install`.
:::

## 1. Create a project

```bash
ottie init my-first-automation
cd my-first-automation
npm install
npx playwright install chromium
```

`npm install` adds the SDK and the web driver; `npx playwright install chromium` downloads the browser, once per machine.

What `ottie init` created:

```text
my-first-automation/
├── flows/
│   ├── submit-invoice.ts     the example flow: fills and submits the demo portal
│   └── hello.mjs             the smallest possible flow, with no browser
├── demo/invoice.html         a demo invoice portal, so the example runs offline
├── inputs/invoice.json       the input for the example
├── test/                     tests for both flows (npm test)
├── ottie.config.json         the plugins your flows run with: the web driver and environment secrets
├── package.json
└── tsconfig.json             for your editor: Node.js runs the .ts files directly
```

## 2. Read the flow

`flows/submit-invoice.ts` is a complete flow:

```ts
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const DEMO_PORTAL = new URL("../demo/invoice.html", import.meta.url).href;

const Input = z.object({
  invoice: z.string().min(1),
  amount: z.number().positive(),
  portal: z.string().url().default(DEMO_PORTAL),
});
type Input = z.output<typeof Input>;

const submitInvoice = step(
  "submit-invoice",
  async (page: WebPage, input: Input) => {
    await page.locator("id=invoice-number").fill(input.invoice);
    await page.locator("id=amount").fill(input.amount.toFixed(2));
    await page.locator("id=api-key").fill(secret("PORTAL_API_KEY"));
    await page.locator("role=button[name='Submit invoice']").click();
    await page.locator("id=status").waitFor({ hasText: input.invoice });
    return page.locator("id=status").textContent();
  },
  { retry: "never", postCondition: (status, _page, input) => status.includes(input.invoice) },
);

export default workflow(
  "demo.submit-invoice",
  async (input) => {
    const page = await web.open(input.portal);
    return submitInvoice(page, input);
  },
  {
    input: Input,
  },
);
```

- **`step()`** makes the work durable: each call is a named step whose result is journaled. `retry: "never"` means that if the run is cut off in the middle of the step, Ottie pauses for a person instead of submitting again. The **post-condition** says what must be true afterwards, or the step fails. Name a step after what it does: the name is how the journal, traces and lockfile know it.
- **`workflow()`** gives the flow an id and a typed input, and reads as a short script of steps. The input is validated (with [Zod](https://zod.dev)) before anything runs.
- **`web.open()`** opens a page in the run; **`locator()`** finds elements by id, role, name or text, and waits for them.
- **`secret()`** is a reference: the value is looked up and typed by the driver, and never appears in your code, the journal, logs or traces.

::: tip The same flow, with an explicit context
`workflow({ id, input, run(ctx, input) })` with `ctx.step("submit-invoice", async () => …, options)`, `ctx.web.open()` and `ctx.secrets.ref()` is equivalent, and the two styles mix in one flow. See [Flows and steps](../concepts/flows-and-steps.md).
:::

## 3. Run it

```bash
PORTAL_API_KEY=demo-key npm start
```

```text
run_id: run_01…
flow: demo.submit-invoice
project: my-first-automation  environment: dev
status: completed
model_calls: 0
result: "Invoice INV-1001 submitted for 250.00"
```

`npm start` runs `ottie run flows/submit-invoice.ts --input-file inputs/invoice.json`. The secret comes from the environment variable; `model_calls: 0` shows that no AI model was used.

## 4. Test it

```bash
npm test
```

The test runs the flow, then runs it again with the same run id: the second time Ottie replays the journal, and the portal is not submitted again.

## 5. See your runs and a trace

```bash
ottie runs
PORTAL_API_KEY=demo-key ottie run flows/submit-invoice.ts --input-file inputs/invoice.json --trace
```

`ottie runs` lists every run in the project's journal (`.ottie/journal.db`), with its status and model calls. `--trace` also writes a trace bundle: each step, each action with its line of code, the page before and after, and the network calls, with secrets masked. Open it with `ottie trace <run-id> --open`.

## Next steps

- **Point it at a real site:** pass `"portal": "https://…"` in the input, and change the selectors to match.
- **Let your coding agent write the next flow:** connect [Ottie's MCP server](../agents/mcp.md) and install the [agent skills](../agents/skills.md).
- **Learn the [core concepts](../concepts/index.md):** durable steps, locators, secrets, healing, runs and traces.
- **Automate a desktop app** with `desktop.launch()` (macOS, Windows and Linux): see [Pages, apps and locators](../concepts/targets-and-locators.md).

::: details This page is tested
A CI job runs these exact commands on every change (`scripts/e2e-quickstart.mjs`), so what you see here is what happens.
:::
