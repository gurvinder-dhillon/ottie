---
title: "Reference Libraries & Ecosystem"
---

<Badge type="info" text="Tier 2 · Living Architecture" /> <Badge type="info" text="Audience: Architects, Legal/Security, Contributors" /> <Badge type="tip" text="Core License Target: Apache 2.0" />

# Reference Libraries & Ecosystem Strategy

Ottie stands on the shoulders of the strongest modern open-source projects. This matrix documents exactly what we **depend on directly**, what we **cherry-pick into first-party modules**, what we **take architectural inspiration from**, and how we maintain strict license hygiene.

## 1. Direct Runtime Dependencies (Ride Actively Maintained Giants)

| Project | License | Role in Ottie | Why Depend (Not Fork) |
| --- | --- | --- | --- |
| **Playwright**<br />`microsoft/playwright` | <Badge type="tip" text="Apache 2.0" /> | Default Web & Electron `DriverProvider` | Industry standard maintained by Microsoft; unmatched CDP, Shadow DOM, auto-wait, and network capture. |
| **Agent Desktop**<br />`vercel-labs/agent-desktop` | <Badge type="tip" text="Apache 2.0" /> | Default Cross-OS Desktop `DriverProvider` (via CLI) | Rust core across macOS AX, Windows UIA, Linux AT-SPI; skeleton & drill traversal; background-first; isolated behind our `DriverProvider` contract so it remains swappable. <Badge type="tip" text="Confirmed (G-S01)" /> on macOS (11/11) and Windows (14/14). Per ADR-006 §11, if `agent-desktop` stalls, the fallback is a fork or our own engine behind `DriverProvider` — never a dependency on smaller reference projects. See [Desktop Capability Matrix](./desktop-capability-matrix.md). |
| **Vercel AI SDK**<br />`vercel/ai` | <Badge type="tip" text="Apache 2.0" /> | The `llm` service for AI steps (`@ottie-ai/llm-ai-sdk`, PH1-T17) | One interface over Anthropic, OpenAI, Google, Bedrock, Azure, OpenAI-compatible servers and local models, with typed structured output; we wrap it and keep no provider code of our own. |
| **MCP TypeScript SDK**<br />`modelcontextprotocol/typescript-sdk` | <Badge type="tip" text="MIT" /> | Official MCP server/client transport for `@ottie-ai/mcp` | Official protocol SDK (`@modelcontextprotocol/sdk`, PH1-T31); keeps `@ottie-ai/mcp` a thin wrapper with zero hand-written JSON-RPC framing. |
| **Zod**<br />`colinhacks/zod` | <Badge type="tip" text="MIT" /> | Schema validation and TypeScript inference across `@ottie-ai/protocol` and `@ottie-ai/sdk` | Industry-standard TypeScript schema validator; re-exported so pack and flow authors need one import. |
| **OpenTelemetry API**<br />`open-telemetry/opentelemetry-js` | <Badge type="tip" text="Apache 2.0" /> | `trace` service export: runs, steps, actions and model calls as spans (`@ottie-ai/trace-otel`, peer dependency `@opentelemetry/api`) | The vendor-neutral standard for traces. Libraries depend only on the API, and the application picks the SDK, exporter and backend, so we ship no exporter code (PH1-T09). |
| **ExcelJS**<br />`exceljs/exceljs` | <Badge type="tip" text="MIT" /> | Excel (`.xlsx`) read/write/formula helpers and activity pack (`@ottie-ai/pack-excel`, PH1-T13) | Mature MIT-licensed OpenXML workbook engine supporting sheets, A1 ranges, and formula expressions + cached results without requiring LibreOffice or Excel installed. |
| **Nodemailer & ImapFlow**<br />`nodemailer/nodemailer`, `postalsys/imapflow` | <Badge type="tip" text="MIT-0 / MIT" /> | SMTP send and IMAP read/MIME helpers (`@ottie-ai/pack-email`, with `mailparser`, PH1-T15) | Industry-standard, zero-native-addon Node.js email stack; Microsoft Graph uses Node's built-in `fetch` directly. |
| **Steel Browser** *(Optional Sandbox)*<br />`steel-dev/steel-browser` | <Badge type="tip" text="Apache 2.0" /> | Optional managed browser pool / stealth & persistent sessions | Batteries-included CDP browser sandbox for cloud/Docker fleets without reinventing session persistence. |

## 2. Selective Cherry-Pick & First-Party Adaptation (References Only, ADR-006 §11)

Where existing projects are narrow, smaller, or tied to legacy wrappers, they stay **references only** (never runtime dependencies per ADR-006 §11): we study them or adapt their best MIT / Apache-2.0 mechanics into clean first-party Ottie packages (preserving full copyright & license attribution):

| Project | License | What We Borrow / Adapt | Why Not Depend Directly |
| --- | --- | --- | --- |
| **PyJAB**<br />`gaozhao1989/pyjab` | <Badge type="tip" text="MIT" /> (v1.6.0+) | `WindowsAccessBridge-*.dll` struct definitions & traversal logic for an optional first-party Java Access Bridge sidecar, for apps Ottie cannot launch (ADR-006 §12). | Windows-only, bitness-coupled, narrow maintenance; wrapping in our own 32/64-bit auto-matched JSON-RPC sidecar eliminates bitness failures. **Adapt only from v1.6.0 or later** (earlier versions are GPLv2). |
| **Marathon**<br />`jalian-systems/marathonv5` | <Badge type="tip" text="Apache 2.0" /> | A Java agent inside the app with a JSON wire protocol: component resolution and event-thread actions for Swing and JavaFX. The approach `legacy.java` takes (ADR-006 §12). | Inactive since 2022, and built around its own IDE and WebDriver protocol. |
| **AssertJ Swing**<br />`assertj/assertj-swing` | <Badge type="tip" text="Apache 2.0" /> | Swing component finders and matchers, and event-thread-safe actions. | A test library, not a driver; we need only its techniques. |
| **PlatynUI**<br />`imbus/robotframework-PlatynUI` | <Badge type="tip" text="Apache 2.0" /> | XPath 2.0 desktop query semantics & normalized UI namespace design (`control`, `item`, `app`, `native`). | Small community, Robot-Framework-centric API surface, mid-migration from .NET to Rust. |
| **Terminator**<br />`mediar-ai/terminator` | <Badge type="tip" text="MIT" /> | Playwright-style chained desktop selector DSL, Windows UIA edge-case lessons, and workflow-recorder event capture patterns. | Windows-heavy today (Linux/macOS less mature); we want cross-OS parity behind one provider boundary. |

## 3. Architectural Inspirations & Ecosystem Integrations

| Project | License | Architectural Pattern Adopted / Integration |
| --- | --- | --- |
| **DeepSeek Harness**<br />`deepseek-ai/deepseek-harness` | <Badge type="tip" text="MIT" /> | Cordis "everything is a service" spine (vendored into the repository), typed events with dispatch modes, reversible effects, profiles and bundles patched by configuration. **Inspiration only** (decided in G-S05, 2026-12-02): neither a dependency nor vendored. DeepSeek's vendored copy spans 12 packages with a long local patch log, and Cordis v4 has shipped only as release candidates; Ottie keeps a minimal registry of its own (ADR-006). |
| **Pi & Pi Durable**<br />`earendil-works/pi` | <Badge type="tip" text="MIT" /> | 1-file `.ts` extensions with live `/reload` & interception guards (`permission-gate`) + append-only SQLite/Postgres event log (`commit_seq`), alarms, and multiplayer WebSocket session streaming. Evaluated in spike G-S02: PH0-T05 builds a small in-house SQLite journal (ADR-004); Pi Durable remains the design reference for sleeps, signals and child tasks in Phase 3. |
| **Google ADK**<br />`google/adk-python` | <Badge type="tip" text="Apache 2.0" /> | Uniform `BaseAgent` / workflow composition (mixing deterministic pipelines & LLM agents), global `BasePlugin` guardrails, and native `McpToolset` interoperability. |
| **Cua Driver & Sandboxes**<br />`trycua/cua` | <Badge type="tip" text="MIT" /> | **Reference only (ADR-006 §11, not a runtime dependency or planned fallback):** studied for element tokens with screenshots, background action patterns, and macOS Apple Silicon (Lume) & Docker/QEMU sandboxes. |
| **Stagehand & Midscene.js**<br />`browserbase/stagehand`, `web-infra-dev/midscene` | <Badge type="tip" text="MIT" /> | Clean hybrid AI primitives (`act`, `extract`, `observe`, `assertAfter`) paired with deterministic action caching. |
| **Browser-Use**<br />`browser-use/browser-use` | <Badge type="tip" text="MIT" /> | Agent-driven browser exploration and its DOM-to-model serialisation. *Adapt* allowed with attribution. |
| **`workflow-use`**<br />`browser-use/workflow-use` | <Badge type="danger" text="AGPL-3.0" /> | "Explore with an agent once → compile into a deterministic, repeatable workflow" loop. **Study only:** no code may be copied or adapted (AGPL). |
| **Notte**<br />`nottelabs/notte` | <Badge type="danger" text="SSPL-1.0" /> | Compact, agent-friendly page perception for web agents. **Study only:** source-available, not open source; no code may be copied or adapted. |
| **Playwright MCP**<br />`microsoft/playwright-mcp` | <Badge type="tip" text="Apache 2.0" /> | Accessibility-snapshot tools with short element refs for agents: the closest prior art for our compact snapshot format and authoring MCP server. |
| **Vercel Workflow SDK**<br />`vercel/workflow` | <Badge type="tip" text="Apache 2.0" /> | Durable TypeScript functions with a replaceable storage and queue backend (a "World": local on `node:sqlite`, Postgres reference implementation, Vercel, Cloudflare, test and simulator). Candidate default executor, evaluated in spike G-S06 (ADR-006). |
| **durable-harness**<br />`vercel-labs/durable-harness` | <Badge type="tip" text="Apache 2.0" /> | Thin adapters joining any agent harness (Pi, OpenCode, Claude Code, Codex) to any Workflow World: the "two plug-in dimensions joined by adapters" pattern ADR-006 follows. |
| **LiteParse**<br />`run-llama/liteparse` | <Badge type="tip" text="Apache 2.0" /> | Local document parsing (PDF text with bounding boxes, Markdown, screenshots, Tesseract OCR, complexity check; Node, Python, WASM, CLI). Candidate default for the `documents` service (ADR-006). Its optional OCRia-nano-1 models are licensed separately ("other" on Hugging Face): review before enabling. Office formats need LibreOffice (MPL-2.0) installed on the worker. |
| **Docling / Unstructured / Marker**<br />`docling-project/docling`, `Unstructured-IO/unstructured`, `datalab-to/marker` | <Badge type="tip" text="MIT / Apache 2.0 / Apache 2.0" /> | Alternative `documents` providers for heavier layouts and tables. Marker's model weights are licensed separately from its code: review before use. |
| **Temporal / Hatchet / Airflow** | <Badge type="tip" text="MIT / Apache 2.0" /> | Swappable `ExecutorPlugin` (Temporal/Hatchet) and external DAG Operator / CLI integration (Airflow, Dagster, Kestra). |
| **OmniParser V2 & UI-TARS** | <Badge type="warning" text="Mixed / AGPL*" /> | Optional local/private visual grounding backends invoked strictly as **external/out-of-process Vision plugins**. |

## 4. Reuse Levels (check before building)

Every GitHub task issue has a **Reference / reuse** section pointing to the projects above that are worth inspecting first. Each pointer carries one of three levels:

| Level | Allowed licences | What you may do |
| --- | --- | --- |
| **Depend** | Apache-2.0, MIT, BSD, ISC | Use as a pinned dependency behind our own contract (for example Playwright, agent-desktop). |
| **Adapt** | Apache-2.0, MIT, BSD, ISC, verified at the exact version or commit you copy from | Copy or port code into a first-party package. Keep the original copyright, add an SPDX header naming the source and licence, and add a `THIRD_PARTY_NOTICES` entry. Record the source version or commit in the PR. |
| **Study** | anything, including copyleft and source-available (AGPL, GPL, SSPL) | Read for ideas and behaviour only. No code, tests or data may be copied; write our own implementation from the idea. |

::: info Licences change: verify at the version you use
Licences above were verified against GitHub on 2026-12-01. They can change between versions: `pyjab` was GPLv2 until 1.6.0 (2026-10-08) and MIT from then on, so only 1.6.0 or later may be adapted. Re-check the licence of the exact version before adapting anything.
:::

## 5. License Hygiene Policy

::: warning Strict Permissive Core Boundary
- **Core Kernel, SDKs, CLI, and First-Party Providers:** Strictly **Apache 2.0** (compatible with MIT and Apache 2.0 dependencies).
- **AGPL / Copyleft / Source-Available Tools (e.g., OmniParser icon models, Windmill, Skyvern, `workflow-use`, Notte):** NEVER statically linked or bundled into the Ottie core. If used at all, they run exclusively as optional, user-installed, out-of-process HTTP/stdio plugins so enterprises face zero license contamination.
- **Attribution:** Any adapted MIT/Apache-2.0 snippets (e.g., JAB bindings inspired by `pyjab v1.6.0+`) carry explicit SPDX headers and `THIRD_PARTY_NOTICES` entries.
:::
