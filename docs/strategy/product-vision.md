---
title: "Product Vision"
---

<Badge type="info" text="Tier 1 · Evergreen Strategy" /> <Badge type="info" text="Audience: All Stakeholders, Investors, Tech Leaders" /> <Badge type="tip" text="Cadence: Rarely Updated" />

# Product Vision

Taskwright is the open-source, code-first automation platform for the AI era: **authored by AI coding agents, compiled into deterministic TypeScript and Python code, self-healed on UI change, and governed like an enterprise RPA suite.**

## 1. The Market Inflection ("Why Now?")

For a decade, enterprises automated repetitive back-office and operational work using legacy Robotic Process Automation (RPA)—UiPath, Automation Anywhere, Microsoft Power Automate, and Blue Prism. Those tools solved a real problem, but they were designed for a pre-AI world:

- **Proprietary drag-and-drop silos:** Workflows live in opaque XML/XAML canvases that cannot be cleanly diffed, code-reviewed, unit-tested, or written by modern AI coding agents.
- **Brittle maintenance tax:** When an ERP or vendor portal shifts a button, traditional bots break and trigger expensive manual maintenance cycles.
- **Punitive enterprise licensing:** Organizations routinely pay tens to hundreds of thousands of dollars annually just to run basic attended and unattended software robots.

Meanwhile, the 2025–2026 wave of **AI Computer-Use Agents (CUAs)** and browser agents proved that AI can understand any UI visually and semantically—yet **pure LLM agents fail in production operations** because running a reasoning model on every click is too slow, too costly at scale, and too unpredictable for finance, healthcare, and regulated workflows.

::: tip The Inflection Point
Modern AI coding agents (Claude Code, Codex, Cursor and others) are now good at writing, testing and repairing real TypeScript and Python code. The winning automation platform no longer needs a proprietary drag-and-drop studio—it needs a **clean, unified, code-first runtime** that coding agents can drive, compile, lock, and maintain autonomously.
:::

## 2. Vision & Mission

### Vision

Become the **open-source standard for universal software automation**—unifying Web, Desktop, Legacy Enterprise Apps, APIs, and AI Agents under one Git-native, extensible platform.

### Mission

Empower every developer, QA engineer, RPA team, and AI agent to build resilient, zero-lock-in automations that run at deterministic code speed and scale safely from a single laptop to global enterprise fleets.

## 3. Who Taskwright Serves (Target Personas)

| Persona | Core Pain Today | How Taskwright Wins Them |
| --- | --- | --- |
| **Software & AI Engineers** | Hate legacy drag-and-drop RPA studios; tired of gluing together Playwright, custom desktop scripts, cron, and flaky LLM loops. | Idiomatic TS & Python SDK, Git-native workflows, MCP server for coding agents, single-file plugins in TypeScript or Python. |
| **RPA Developers & CoE Teams** | Crushed by UiPath/AA licensing costs and selector breakage across SAP, legacy Java Swing, Citrix, and web portals. | Hybrid Web + Desktop + Java + Vision in one workflow, self-healing lockfiles, work queues, vault, and HITL takeover. |
| **QA & Test Automation Engineers** | Need reliable end-to-end tests spanning browsers *and* native desktop apps (Electron, macOS, Windows, Linux) without flaky selectors. | Playwright-style chained locators + PlatynUI-style XPath, auto-wait, time-travel trace viewer, deterministic CI speed. |
| **Startups & Lean Ops Teams** | Need to automate vendor portals, onboarding, billing, and data syncs without hiring a dedicated RPA consulting team. | Zero-config `taskwright dev` (embedded SQLite durability), an AI coding agent drafts the bot, Apache 2.0 open source. |
| **Enterprise Architects & Tech Leaders** | Require governance, RBAC, PII redaction, audit trails, air-gapped LLMs, and integration with existing Temporal, Airflow, or CyberArk stacks. | No proprietary format to be locked into, swappable orchestrator and vault plugins, read-only healer, secrets injected below the model. |
| **Investors & Strategic Partners** | Looking for the category-defining open-source successor to legacy multi-billion-dollar RPA incumbents in the AI-agent era. | Developer-led OSS adoption wedge + compounding plugin ecosystem + enterprise control-plane monetization path. |

## 4. Core Design Principles

1. **Deterministic by Default, Agentic on Ambiguity:** Compile AI explorations into deterministic code that runs at zero LLM token cost on the happy path; invoke AI only when layouts change or unstructured reasoning is genuinely required.
2. **Code-First, Git-Native, Agent-Friendly:** Real TypeScript and Python code—versioned in Git, reviewed in PRs, tested in CI, and authored effortlessly by AI coding agents.
3. **Extensible Without Waiting on Core:** Everything from OS drivers (SAP, Java, Citrix) to durability (built-in journal, Temporal), vaults (CyberArk, AWS), and approvals (Slack, Teams) is a plugin under one contract.
4. **APIs Before UIs:** When a stable API exists, use it. UI automation is the fallback for systems without one, not the product's identity.
5. **Proven, Not Claimed:** Every capability is backed by automated tests in CI; "supported" means tested.
6. **Build on Giants, Never Fork High-Churn Drivers:** Consume well-maintained upstream drivers (Playwright, `vercel-labs/agent-desktop`) behind a stable contract; own the permanent RPA brain.
7. **Dual-Plane Simplicity:** One process locally (`taskwright dev`), cleanly separable into Worker Fleet + Durable Control Plane in production—or embeddable as a standalone kernel inside Airflow, Temporal, or Google ADK.
8. **Security by Architecture, Not Prompts:** Blind secret injection, automatic PII redaction before vision fallback, and capability-restricted execution scopes.

## 5. Explicit Non-Goals

::: warning What Taskwright Will NOT Build
- **No proprietary drag-and-drop programming language:** Visual views exist for observability, trace replay, and human approvals—never as a replacement for real code.
- **No rebuilding browser or OS accessibility engines from scratch:** We wrap Playwright and `agent-desktop` (and swap cleanly if better upstream drivers emerge).
- **No forced all-or-nothing orchestrator lock-in:** Teams already standardized on Temporal, Airflow, or Google ADK must be able to adopt our Automation Kernel standalone on day one.
- **No AGPL viral contamination in the core:** Core kernel and first-party SDKs remain strictly permissive (Apache 2.0 / MIT).
:::
