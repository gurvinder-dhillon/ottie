---
title: "Introduction"
---

# Introduction

**Ottie is open-source, code-first automation for the work that still happens on screens.** Your coding agent writes an automation, called a flow, as plain TypeScript or Python. Ottie runs it across web apps, desktop apps and APIs: deterministically, durably, and with secrets kept out of everything it records.

::: tip You will learn
- what problem Ottie solves, and for whom;
- how a flow is written, run and repaired;
- what is in the box;
- when Ottie is the right tool, and when it is not.
:::

## Why Ottie exists

Invoices are keyed into supplier portals. Orders are copied between an ERP and a spreadsheet. Reports are downloaded from a site with no API. Much of this work runs through screens, and automating it has meant choosing between two imperfect options.

| | RPA suites | AI computer-use agents | **Ottie** |
| --- | --- | --- | --- |
| Who builds the automation | a specialist, in a proprietary designer | nobody: the agent improvises each run | **your coding agent, as code you review** |
| Cost per run | licence per bot | model calls on every step | **no model calls on the happy path** |
| Same result every run | yes, until a screen changes | not guaranteed | **yes: the flow is code** |
| When a screen changes | the bot breaks | the agent adapts, unpredictably | **heals from recorded fingerprints, then you review the fix** |
| Review, test, version | hard: exported files | not applicable | **pull requests, tests, git** |
| Survives a crash mid-run | partly | no | **yes: no step is repeated** |

Ottie uses AI where it is strongest, **writing** the automation, and ordinary code where you need guarantees, **running** it.

## How it works

```mermaid
flowchart LR
  A["Coding agent<br/>(Claude Code, Codex, Cursor…)"] -- "MCP: snapshot, try_step, run" --> K
  D["You"] -- "review the PR" --> F
  A -- "writes" --> F["Flow<br/>flows/submit-invoice.ts"]
  F -- "ottie run" --> K["Ottie runtime<br/>journal · locators · secrets · traces"]
  K --> W["Web<br/>(Playwright)"]
  K --> P["Desktop apps<br/>(accessibility APIs)"]
  K --> I["APIs, documents,<br/>Excel, email"]
```

1. **Author.** Your coding agent connects to Ottie's MCP server. It takes a snapshot of the real page or app, tries a step without side effects, writes the flow, and runs it, until it works. You can also write flows by hand: it is just code.
2. **Review.** The flow goes through your usual pull request: code review, tests (`ottie test` replays it against recorded snapshots), version control.
3. **Run.** `ottie run`, the SDK in your own code, or your orchestrator (Temporal, Airflow) runs it. Every step is journaled, every action is an event, and a trace shows what happened on screen.
4. **Repair.** When a selector breaks, Ottie looks the element up again from the fingerprints it recorded. A heal is used only in a step whose post-condition still holds. `ottie fix <run>` explains a failure and proposes the change, and your coding agent can do the same through MCP.

## What is in the box

- **The SDK,** for TypeScript (`@ottie-ai/sdk`) and Python (`ottie`): `workflow()`, named durable steps (`step()` in TypeScript, `ctx.step` in Python), web pages and desktop apps with auto-waiting locators, secret references, typed AI steps.
- **The CLI** (`ottie`): `init`, `run`, `runs`, `trace`, `test`, `fix`, `dev` and `doctor`.
- **The [MCP server](../agents/mcp.md)** (`@ottie-ai/mcp`), which coding agents use to write and repair flows, and **[agent skills](../agents/skills.md)** that teach them how.
- **Drivers:** web through Playwright, desktop apps through accessibility APIs (macOS today, Windows and Linux next).
- **Activity packs:** API steps from OpenAPI specs, documents, Excel and email.
- **Operations:** a local SQLite journal, run history and reports, trace bundles and a viewer, OpenTelemetry export, environment profiles, an encrypted vault and the OS keychain.

## When to use Ottie

**A good fit:**

- repetitive, rule-based work on web or desktop applications, especially ones without an API;
- processes that must be audited, reviewed, or never done twice (payments, invoices, payroll);
- teams that already use coding agents and want automations to live in git like the rest of their code;
- replacing RPA bots that break whenever a screen changes.

**Not the right tool:**

- end-to-end testing of your own web app: use [Playwright Test](https://playwright.dev) (Ottie runs your Playwright code too, see [From Playwright to Ottie](../guides/from-playwright.md));
- one-off tasks you would rather describe in a sentence than review as code: a general computer-use agent is simpler there;
- work that has a good API already: call it directly (or with Ottie's [OpenAPI steps](../concepts/plugins-and-configuration.md#activity-packs), when it is part of a larger flow).

## Next steps

- **[Quickstart](./quickstart.md):** create a project and run your first flow, in about five minutes.
- **[Core concepts](../concepts/index.md):** flows and steps, locators, secrets, healing, runs and traces.
- **[Installation](./installation.md):** everything you need on a machine, and `ottie doctor` to check it.
