# Ottie

[![ci](https://github.com/gurvinder-dhillon/ottie/actions/workflows/ci.yml/badge.svg)](https://github.com/gurvinder-dhillon/ottie/actions/workflows/ci.yml)
[![licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)

**Automation your coding agent writes. A runtime you can trust.**

Ottie is open-source, code-first automation for the work that still happens on screens: supplier portals, ERPs, desktop apps without an API. Your coding agent (Claude Code, Codex, Cursor…) writes a flow as plain TypeScript or Python. Ottie runs it deterministically, with zero model calls, survives a crash without repeating a step, keeps secrets out of everything it records, and heals broken selectors through changes you review.

```ts
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "finance.submit-invoice",
  input: z.object({ portal: z.string().url(), invoice: z.string(), amount: z.number() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "submit",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("id=amount").fill(input.amount.toFixed(2));
        await page.locator("id=api-key").fill(ctx.secrets.ref("PORTAL_API_KEY")); // never in code or logs
        await page.locator("role=button[name='Submit invoice']").click();
        return page.locator("id=status").textContent();
      },
      { retry: "never", postCondition: (status) => status.includes(input.invoice) }, // never submitted twice
    );
  },
});
```

```bash
ottie run flows/submit-invoice.ts --input '{"portal":"https://…","invoice":"INV-1","amount":250}'
# status: completed · model_calls: 0
```

## Why Ottie

- **RPA suites** lock automations in proprietary designers, break when screens change, and charge per bot.
- **AI computer-use agents** pay for model calls on every click and may not do the same thing twice.
- **Ottie** uses AI to _write_ the automation, as code you review, and runs it like code: deterministic, durable, auditable.

|                                  |                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Written by your coding agent** | through Ottie's MCP server: it looks at the real page or app, tries a step, runs the flow, reads why it failed |
| **Deterministic**                | zero model calls on the happy path, and every run reports `model_calls`                                        |
| **Durable**                      | every step is journaled; a resumed run never repeats a completed step                                          |
| **Web, desktop and APIs**        | Playwright for the web, accessibility APIs for desktop apps (macOS today), OpenAPI, documents, Excel, email    |
| **Self-healing, reviewed**       | broken selectors are found again from recorded fingerprints, used only when the step's post-condition holds    |
| **Secrets stay secret**          | flows hold references; the driver types the value, and it is masked everywhere                                 |
| **TypeScript and Python**        | the same runtime, the same guarantees                                                                          |

## Get started

```bash
curl -fsSL https://raw.githubusercontent.com/gurvinder-dhillon/ottie/main/scripts/install/install.sh | sh
ottie init my-first-automation && cd my-first-automation && npm install
PORTAL_API_KEY=demo-key npm start
```

Then let your coding agent write the next one:

```bash
npx skills add gurvinder-dhillon/ottie     # teaches your agent to write and fix Ottie flows
```

The [Quickstart](docs/getting-started/quickstart.md) walks through it in five minutes: a real flow on a bundled demo page, its run history and its trace.

> **Pre-alpha.** Ottie is not on npm or PyPI yet; the first alpha is being prepared. Until then, [install from source](docs/getting-started/installation.md#from-source). Desktop automation runs on macOS today; Windows and Linux are next.

## Documentation

- [Introduction](docs/getting-started/introduction.md): what Ottie is, how it works, when to use it
- [Installation](docs/getting-started/installation.md) and [Quickstart](docs/getting-started/quickstart.md)
- [Core concepts](docs/concepts/index.md): flows and steps, locators, secrets, healing, runs and traces, plugins
- [Coding agents](docs/agents/index.md): connect the [MCP server](docs/agents/mcp.md) to Claude Code, Codex, Cursor, VS Code, Copilot, opencode, Gemini or Antigravity, and install the [agent skills](docs/agents/skills.md)
- Guides: [web](docs/guides/web.md), [desktop](docs/guides/desktop.md), [APIs, documents, Excel and email](docs/guides/apis-and-data.md), [AI steps](docs/guides/ai-steps.md), [secrets](docs/guides/secrets.md), [testing](docs/guides/testing.md), [debugging](docs/guides/debugging.md), [healing](docs/guides/healing.md), [production](docs/guides/production.md), [Python](docs/guides/python.md), [from Playwright](docs/guides/from-playwright.md), [library mode and UiPath](docs/guides/library-mode.md), [orchestrators](docs/guides/orchestrators.md)
- Reference: [CLI](docs/reference/cli.md), [configuration](docs/reference/configuration.md), [environment variables](docs/reference/environment-variables.md), [TypeScript SDK](docs/reference/sdk.md), [Python SDK](docs/reference/python.md)
- For coding agents: the built docs site serves `llms.txt` and `llms-full.txt`

The docs are a site: `pnpm docs:dev` serves it locally.

## Contributing

Ottie is built in the open. [CONTRIBUTING.md](CONTRIBUTING.md) explains the repository, the development setup and how we work; [AGENTS.md](AGENTS.md) has the rules for humans and coding agents. The design, ADRs and roadmap are in the [project docs](docs/project/index.md).

Licence: [Apache-2.0](LICENSE).
