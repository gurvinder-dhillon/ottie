# Ottie: open-source RPA your coding agent builds and maintains

[![ci](https://github.com/gurvinder-dhillon/ottie/actions/workflows/ci.yml/badge.svg)](https://github.com/gurvinder-dhillon/ottie/actions/workflows/ci.yml)
[![licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)

**Ottie is an open-source, code-first alternative to UiPath, Automation Anywhere and Power Automate.** Your coding agent (Claude Code, Codex, Cursor, Copilot) writes your RPA automations as plain TypeScript or Python and keeps them working when screens change. Ottie runs them like software: deterministic, durable, auditable, with no per-bot licence.

- **No designer, no drag and drop.** Tell your agent what to automate. It looks at the real app, writes the bot, tests it and fixes it.
- **Everything RPA touches:** web apps, desktop apps, APIs, documents, Excel and email, in one flow and one selector language.
- **Runs without AI.** Zero model calls on the happy path, so a bot behaves the same on run one thousand as on run one, and costs nothing per run.
- **Never does a step twice.** Every step is journaled: a crashed run resumes where it stopped, and a payment or submission is never repeated.
- **Heals itself, with you in charge.** When a screen changes, Ottie finds the element again and proposes the fix as a change you review.
- **Secrets never leak.** Bots hold references; the value is typed at the last moment and masked in every log, trace and journal.
- **Apache-2.0.** Your bots are code in your repository: review them in pull requests, test them in CI, run them anywhere.

## Start in three sentences to your agent

```bash
npx skills add gurvinder-dhillon/ottie      # gives your agent Ottie's skills
```

> **You:** Set up Ottie in this folder. Only allow https://erp.example.com.
>
> **You:** Automate entering a supplier invoice in our ERP: invoice number and amount in, the confirmation out. The login is the secret `ERP_PASSWORD`. Make it safe to re-run, and test it.
>
> **You (a month later):** Last night's invoice run failed, run id `inv-0412`. Fix it.

The [skills](docs/agents/skills.md) teach the agent to install Ottie, look at and try steps on only the apps you named (through Ottie's [MCP server](docs/agents/mcp.md), or the [`ottie` CLI](#the-ottie-cli) when the agent has no MCP), write a durable flow, and repair a failed run without repeating anything. They work with Claude Code, Codex, Cursor, VS Code, Copilot, opencode, Gemini, Antigravity and any agent that reads [Agent Skills](https://agentskills.io).

What you review is ordinary code:

```ts
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const enterInvoice = step(
  "enter-invoice",
  async (erp: WebPage, invoice: string, amount: number) => {
    await erp.locator("id=invoice-number").fill(invoice);
    await erp.locator("id=amount").fill(amount.toFixed(2));
    await erp.locator("id=password").fill(secret("ERP_PASSWORD")); // a reference, never the value
    await erp.locator("role=button[name='Post invoice']").click();
    return erp.locator("id=status").textContent();
  },
  { retry: "never", postCondition: (status, _erp, invoice) => status.includes(invoice) }, // never posted twice
);

export default workflow(
  "finance.enter-invoice",
  async (input) => {
    const erp = await web.open("https://erp.example.com/invoices/new");
    return enterInvoice(erp, input.invoice, input.amount);
  },
  { input: z.object({ invoice: z.string(), amount: z.number() }) },
);
```

```bash
ottie run flows/enter-invoice.ts --input '{"invoice":"INV-1","amount":250}'
# status: completed · model_calls: 0
```

Every release is rehearsed this way before it ships: a fresh agent with only the skills sets up a project, writes a bot through the MCP server and fixes it after the page changes ([`scripts/agent-rehearsal.mjs`](scripts/agent-rehearsal.mjs)).

## Ottie and traditional RPA

|                        | UiPath, Automation Anywhere, Power Automate | AI computer-use agents   | **Ottie**                                                    |
| ---------------------- | ------------------------------------------- | ------------------------ | ------------------------------------------------------------ |
| Who builds the bot     | a developer in a proprietary designer       | the model, on every run  | **your coding agent, as code you review**                    |
| Format                 | proprietary project files                   | none (a prompt)          | **TypeScript or Python in Git**                              |
| Cost per run           | per-bot licences                            | model calls on each step | **none: zero model calls**                                   |
| Same result every time | yes                                         | not guaranteed           | **yes**                                                      |
| When a screen changes  | the bot breaks until someone edits it       | it improvises            | **heals from recorded fingerprints; you approve the change** |
| Crash halfway through  | depends on how the bot was built            | starts again             | **resumes; completed steps are never repeated**              |
| Licence                | commercial                                  | commercial APIs          | **Apache-2.0**                                               |

Already on UiPath? Call Ottie flows from a UiPath process while you move ([library mode](docs/guides/library-mode.md)).

## What it automates today

| Area               | Status                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| Web apps           | ✅ any site, in Chromium through Playwright                                                               |
| Desktop apps       | ✅ macOS, Windows and Linux (accessibility APIs) · ✅ Java Swing/AWT on every OS                          |
| APIs               | ✅ any OpenAPI spec                                                                                       |
| Documents and data | ✅ PDFs and scanned documents (local OCR), Excel, email (IMAP/SMTP, Microsoft 365)                        |
| AI steps           | ✅ extraction and classification when a step needs judgement, with typed outputs                          |
| Languages          | ✅ TypeScript and Python, with the same guarantees                                                        |
| Orchestration      | ✅ runs from the CLI, CI or your scheduler · 🔜 Ottie's own scheduler, work queues and unattended workers |

See the [roadmap](docs/sdlc/roadmap.md) for what comes next.

> **Pre-alpha.** The first alpha is being prepared and Ottie is not on npm or PyPI yet, so an agent cannot install it until then. To try it today, [install from source](docs/getting-started/installation.md#from-source).

## The `ottie` CLI

Everything the agent does is a command you can run yourself, and an agent without MCP uses the same commands:

```bash
curl -fsSL https://raw.githubusercontent.com/gurvinder-dhillon/ottie/main/scripts/install/install.sh | sh
ottie init my-first-automation && cd my-first-automation && npm install
PORTAL_API_KEY=demo-key npm start
```

| Command                                      | What it does                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ottie init [dir]`                           | a new project: configuration, an example flow with a demo page, and tests                                   |
| `ottie snapshot --url <url>` / `--app <app>` | look at an allow-listed page or app: a compact accessibility tree with short refs, framed as untrusted data |
| `ottie try --action fill --selector <sel>`   | try one step on it, not journaled, to check a selector before it goes into a flow                           |
| `ottie close`                                | close the pages and apps `snapshot` opened                                                                  |
| `ottie run <flow>`                           | run a flow, journaled: a crashed run resumes, a completed step is never repeated                            |
| `ottie test`                                 | replay a flow against recorded screens, or run the project's tests                                          |
| `ottie runs [run-id]`                        | run history, steps and events                                                                               |
| `ottie trace <run-id>`                       | write the trace viewer for a run recorded with `--trace`                                                    |
| `ottie fix <run-id>`                         | diagnose a failed run, apply reviewed heals, and resume it without repeating a step                         |
| `ottie dev`                                  | a local runtime with an HTTP API, for development                                                           |
| `ottie doctor`                               | check this machine: Node.js, drivers, browsers, desktop permissions, the Python SDK                         |

`ottie snapshot` and `ottie try` only reach the origins and apps listed under `authoring` in `ottie.config.json`. A Java Swing app is `--app java:dist/app.jar`. Every command and flag is in the [CLI reference](docs/reference/cli.md).

The [Quickstart](docs/getting-started/quickstart.md) walks through it in five minutes: a real bot on a bundled demo page, its run history and its trace.

## Documentation

- [Coding agents](docs/agents/index.md): the [skills](docs/agents/skills.md), and the [MCP server](docs/agents/mcp.md) for Claude Code, Codex, Cursor, VS Code, Copilot, opencode, Gemini and Antigravity
- [Introduction](docs/getting-started/introduction.md): what Ottie is, how it works, when to use it
- [Installation](docs/getting-started/installation.md) and [Quickstart](docs/getting-started/quickstart.md)
- [Core concepts](docs/concepts/index.md): flows and steps, locators, secrets, healing, runs and traces, plugins
- Guides: [web](docs/guides/web.md), [desktop](docs/guides/desktop.md), [Java apps](docs/guides/java.md), [APIs, documents, Excel and email](docs/guides/apis-and-data.md), [AI steps](docs/guides/ai-steps.md), [secrets](docs/guides/secrets.md), [testing](docs/guides/testing.md), [debugging](docs/guides/debugging.md), [healing](docs/guides/healing.md), [production](docs/guides/production.md), [Python](docs/guides/python.md), [from Playwright](docs/guides/from-playwright.md), [library mode and UiPath](docs/guides/library-mode.md), [orchestrators](docs/guides/orchestrators.md)
- Reference: [CLI](docs/reference/cli.md), [configuration](docs/reference/configuration.md), [environment variables](docs/reference/environment-variables.md), [TypeScript SDK](docs/reference/sdk.md), [Python SDK](docs/reference/python.md)
- For coding agents: the built docs site serves `llms.txt` and `llms-full.txt`

## Contributing

Ottie is built in the open. [CONTRIBUTING.md](CONTRIBUTING.md) explains the repository, the development setup and how we work; [AGENTS.md](AGENTS.md) has the rules for humans and coding agents. The design, ADRs and roadmap are in the [project docs](docs/project/index.md).

Licence: [Apache-2.0](LICENSE).
