---
title: "Features & Capabilities"
---

<Badge type="info" text="Tier 1 · Stable Product Catalog" /> <Badge type="info" text="Audience: Product, QA, RPA Devs, Engineers, Investors" /> <Badge type="tip" text="Canonical IDs: CAP-01 .. CAP-28" />

# Features & Capabilities Catalog

The master registry of every capability Taskwright will deliver. Every item carries a permanent **`CAP-xx`** identifier that links forward to the [Phased Roadmap](../sdlc/roadmap.md), PRDs and GitHub issues. A capability is only marked shipped when automated tests in CI cover it. Phases shown as *PH0 → PH2* arrive in slices.

## 1. Authoring & Multi-Surface Execution

| ID | Capability | Description | Phase |
| --- | --- | --- | --- |
| `CAP-01` | **Unified TypeScript & Python SDK** | Strongly typed SDKs (Zod / Pydantic) with the same workflow, locator, step and secret primitives in both languages. TypeScript first in Phase 0; the Python SDK (generated client, kernel bundled in the wheel) ships in Phase 1. | <Badge type="tip" text="PH0 → PH1" /> |
| `CAP-02` | **Hybrid Multi-Surface Workflows** | One workflow operates across browser, native desktop, legacy Java Swing, screenshots and HTTP APIs with shared state and one trace. Web + macOS desktop in Phase 0; more surfaces each phase. | <Badge type="tip" text="PH0 → PH2" /> |
| `CAP-03` | **Playwright-Style Chained Locators & Auto-Wait** | Persistent semantic selectors (`role=button[name='Save']`, chained containers) with built-in auto-waiting, visibility/enabled checks, and transparent `STALE_REF` recovery. | <Badge type="tip" text="PH0" /> |
| `CAP-04` | **XPath Structural Queries** | Expressive ancestor/sibling/predicate queries (`//Table//Row[contains(.,'Total')]/Cell[3]`) evaluated against the canonical UI tree for complex enterprise grids. | <Badge type="info" text="PH2" /> |
| `CAP-13` | **Demonstrate-to-Code Workflow Recorder** | Records human web + desktop interactions alongside accessibility trees and emits clean, idiomatic, reviewable TypeScript/Python code + lockfiles. | <Badge type="info" text="PH2" /> |
| `CAP-15` | **Network-to-API Promoter** | Captures authenticated XHR/Fetch/GraphQL traffic during exploration and lets developers/agents promote stable UI clicks into direct typed HTTP calls reusing browser sessions. | <Badge type="info" text="PH2" /> |
| `CAP-25` | **API & HTTP Steps (OpenAPI)** | Typed API steps generated from OpenAPI specs, reusing the flow's secrets and sessions. APIs before UIs: use an API whenever a stable one exists. | <Badge type="info" text="PH1" /> |
| `CAP-26` | **Office & Document Helpers** | Excel, PDF and email (IMAP/SMTP, Microsoft Graph) helpers for the everyday back-office steps around UI automation. | <Badge type="info" text="PH1" /> |

## 2. Pluggable Drivers & Extensibility

| ID | Capability | Description | Phase |
| --- | --- | --- | --- |
| `CAP-06` | **Web & Electron Provider (Playwright / CDP)** | First-class browser automation, multi-tab handling, Shadow DOM, network interception, downloads, and persistent session profiles. | <Badge type="tip" text="PH0" /> |
| `CAP-07` | **Cross-Platform Desktop Provider (`agent-desktop`)** | Native automation via `agent-desktop`: macOS AX in Phase 0, Windows UIA and Linux AT-SPI in Phase 1, unattended Windows workers in Phase 3. Pending spike G-S01. | <Badge type="tip" text="PH0 → PH3" /> |
| `CAP-08` | **Screenshot & Vision Grounding Provider** | Screen and window capture with coordinate fallback (Phase 1); pluggable visual grounding models for Citrix, RDP and canvas UIs (Phase 2). | <Badge type="info" text="PH1 → PH2" /> |
| `CAP-14` | **Legacy Java Swing/AWT Provider (32/64-bit JAB)** | First-party Windows Java Access Bridge sidecar auto-routed for `SunAwtFrame`/`SunAwtDialog` windows with automatic 32-bit vs. 64-bit JVM bitness matching. | <Badge type="info" text="PH2" /> |
| `CAP-09` | **One Plugin Contract (In-Process + stdio)** | One `definePlugin` contract for drivers, hooks, tools and secret stores; TypeScript plugins run in-process, Python or any language over JSON-RPC on stdio (ADR-003). Verified by the Provider TCK. | <Badge type="tip" text="PH0" /> |
| `CAP-10` | **Plugin Hooks & Single-File Plugins** | `beforeAction`, `afterAction` and `onTargetNotFound` hooks, approval gates and custom MCP tools, written as one file in `.taskwright/plugins/`. | <Badge type="info" text="PH1" /> |
| `CAP-27` | **Flow Testing (`taskwright test`)** | Run flows in CI against recorded snapshots and fixture apps, so automations are tested like any other code. | <Badge type="info" text="PH1" /> |

## 3. AI-Agent Native Authoring & Self-Healing

| ID | Capability | Description | Phase |
| --- | --- | --- | --- |
| `CAP-05` | **Authoring MCP Server (Snapshot / Try Step / Run)** | `snapshot`, `try_step` and `run` over MCP so Claude Code, Codex, Cursor and Google ADK can inspect live apps and author flows (Phase 0). A run-time MCP server exposing flows as tools follows in Phase 3. | <Badge type="tip" text="PH0 → PH3" /> |
| `CAP-11` | **Selector Lockfile (per flow)** | Per-flow lockfiles with element fingerprints, stable keys and deterministic serialization (ADR-005), so production runs make no model calls. Recording and resolution in Phase 0. | <Badge type="tip" text="PH0" /> |
| `CAP-12` | **Tiered Self-Healing & Automated Git PR Loop** | Healing ladder: alternate fingerprints and structural diff (Phase 1), then small model, local vision, budgeted frontier model and a person (Phase 2). A heal counts only if the post-condition passes; production heals become reviewed pull requests. | <Badge type="info" text="PH1 → PH2" /> |
| `CAP-23` | **Typed Document AI & Uniform Agent/Flow Composition** | Schema-validated PDF/invoice extraction with confidence thresholds + ADK-style uniform composition mixing deterministic code steps, reusable flows, and autonomous LLM agent nodes. | <Badge type="info" text="PH4" /> |
| `CAP-28` | **AI Step Primitives** | Explicit `ai.extract` and `ai.classify` steps with typed (Zod / Pydantic) outputs and confidence, through a pluggable model provider layer. Counted in the run's model-call metric. | <Badge type="info" text="PH1" /> |

## 4. Durable Orchestration, HITL & Enterprise Ops

| ID | Capability | Description | Phase |
| --- | --- | --- | --- |
| `CAP-16` | **Durable Step Journal** | Journaled, at-least-once steps with `check` probes and idempotency keys (ADR-004). SQLite step journal and crash resume in Phase 0; sleeps, signals, Postgres and remote workers in Phase 3. | <Badge type="tip" text="PH0 → PH3" /> |
| `CAP-17` | **Work Queues, Idempotency, SLAs & Dead-Letter Replay** | Enterprise RPA transaction queues with schema validation, deduplication keys, priority lanes, retry backoff, SLA alerts, and bulk DLQ replay. | <Badge type="warning" text="PH3" /> |
| `CAP-18` | **Schedules, Webhooks & Pluggable Triggers** | Built-in Cron and HTTP webhooks plus pluggable triggers for Email/IMAP, S3/SharePoint file arrivals, Kafka/SQS, and OS window events. | <Badge type="warning" text="PH3" /> |
| `CAP-19` | **HITL Action Center & Live WebRTC/noVNC Takeover** | Auto-generated approval forms (from Zod/Pydantic schemas), Slack/Teams/Email routing, and live interactive browser/desktop takeover to resolve 2FA/CAPTCHA and resume execution. | <Badge type="warning" text="PH3" /> |
| `CAP-20` | **Secrets & Authenticated Session Vault (Blind Injection)** | Secrets held as references and injected by the driver at the moment of typing, masked everywhere (Phase 0); local encrypted vault (Phase 1); session and identity vault plus CyberArk / HashiCorp / AWS plugins (Phase 3). | <Badge type="tip" text="PH0 → PH3" /> |
| `CAP-21` | **Time-Travel Trace Viewer & `taskwright fix`** | Structured run events from Phase 0; trace bundle and viewer (code line, tree diff, screenshots, network, model cost) and `taskwright fix <run-id>` in Phase 1. | <Badge type="tip" text="PH0 → PH1" /> |
| `CAP-22` | **Swappable Orchestrators (Temporal, Airflow, ADK)** | First-class `ExecutorPlugin` for Temporal/Hatchet, thin Python Operators/CLI for Airflow/Dagster/Kestra, and seamless `McpToolset` integration for Google ADK / LangGraph. | <Badge type="info" text="PH4" /> |
| `CAP-24` | **Enterprise Governance, Sandboxes & Domain Packs** | PII redaction and per-flow model policy (Phase 2); RBAC, SSO and audit (Phase 3); sandbox fleets and the plugin registry (Phase 4). | <Badge type="info" text="PH2 → PH4" /> |
