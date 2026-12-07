---
title: "Project documentation"
---

<Badge type="info" text="Open-Source Code-First RPA" /> <Badge type="info" text="AI-Agent Native" /> <Badge type="tip" text="Apache 2.0 Core" />

# Project documentation

**Ottie** is a next-generation, open-source, code-first Robotic Process Automation (RPA) and Agentic Automation platform—built to be **authored by AI coding agents as plain TypeScript & Python code, run deterministically, healed on UI change through reviewed pull requests, and extended through one plugin contract** across Web, Desktop, Legacy Enterprise Apps, and Vision. **Status: pre-alpha.** Phase 0 is complete and Phase 1, the developer alpha, is nearly built (see the [roadmap](../sdlc/roadmap.md)). To use Ottie, start with the [Introduction](../getting-started/introduction.md); this section is for the people building it, evaluating it in depth, or investing in it.

::: info Core Thesis
Legacy RPA tools (UiPath, Automation Anywhere, Power Automate) lock enterprises into brittle drag-and-drop silos. Pure AI computer-use agents are too slow, expensive, and non-deterministic for high-volume production ops. **Ottie unifies both worlds:** deterministic by default (zero LLM cost on the happy path), agentic on ambiguity, and pluggable from OS drivers all the way up to enterprise orchestrators.
:::

## Choose Your Reading Path

This documentation portal is tailored for every stakeholder evaluating, building on, or investing in Ottie.

- **[Executive & Market Brief](../strategy/product-vision.md)** (Investors & Tech Leaders) — Start with **Product Vision**, continue to **MOAT & Positioning**, then review **GTM & Community** and the **Phased Roadmap**.
- **[Architecture, Security & Stack](../architecture/system-architecture.md)** (Enterprise Architects & Buyers) — Explore the **Two-Plane Architecture**, **Plugin & SDK Design** (SAP, Java, Temporal, Airflow), the **Threat Model**, and **Reference Libraries & License Hygiene**.
- **[Usage, Capabilities & Plugins](../strategy/usage-and-extensibility.md)** (RPA, QA & Automation Developers) — See hybrid **Web + Desktop + Java + Vision** workflows in action, browse the **Capability Catalog**, and learn how to build your own plugins in TypeScript or Python.
- **[SDLC, ADRs, Roadmap & Testing](../sdlc/index.md)** (Core Team & OSS Contributors) — Review **ADR-001 & ADR-002 (Initial Repo Structure)**, then jump into the **SDLC Hub**, **Phased Roadmap**, and PRD/Story templates.
## Documentation Map & Governance Tiers

Docs are intentionally separated by **audience** and **change frequency** so public evergreen docs never rot alongside fast-moving sprint artifacts.

| Tier & Folder | Documents | Primary Audience | Update Cadence |
| --- | --- | --- | --- |
| **Tier 1 · Strategy**<br />`docs/strategy/` | [Product Vision](../strategy/product-vision.md), [MOAT & Positioning](../strategy/moat-and-positioning.md), [Usage & Extensibility](../strategy/usage-and-extensibility.md), [GTM & Community](../strategy/gtm-and-community.md) | Investors, Execs, Tech Leaders, Buyers, Community | Rare (Quarterly / Major Shifts) |
| **Tier 1 · Product**<br />`docs/product/` | [Features & Capabilities (CAP-01..28)](../product/features-and-capabilities.md) | Product, QA, RPA Devs, Engineers, Investors | Low (Capability Additions) |
| **Tier 2 · Architecture**<br />`docs/architecture/` | [System Architecture](../architecture/system-architecture.md), [Plugin & SDK Design](../architecture/plugin-and-sdk-design.md), [Reference Libraries](../architecture/reference-libraries.md), [ADR-001](../architecture/adr/ADR-001-core-runtime-and-plugins.md), [ADR-002](../architecture/adr/ADR-002-initial-repo-structure.md), [ADR-003](../architecture/adr/ADR-003-single-plugin-model.md), [ADR-004](../architecture/adr/ADR-004-step-execution-contract.md), [ADR-005](../architecture/adr/ADR-005-lockfile-format.md), [Threat Model](../architecture/threat-model.md) | Architects, Core Engineers, Plugin Authors, Security | Medium (Living Contracts) & Append-Only (ADRs) |
| **Tier 3 · SDLC**<br />`docs/sdlc/` | [SDLC Hub](../sdlc/index.md), [Testing & Proof](../sdlc/testing-and-proof.md), [Phased Roadmap (Gate, PH0..PH4)](../sdlc/roadmap.md), [Requirements / PRDs](../sdlc/requirements/_template-prd.md); tasks and stories live in GitHub Issues | Core Builders, PMs, QA, AI Coding Agents | High (Active Delivery) |

::: info Background research
The original market and technology research that preceded these docs (landscape of commercial and open-source RPA, AI-native automation, build-vs-fork analysis, and sources) is kept as the [Code-First RPA Blueprint](../research/code-first-rpa-blueprint.md). Where it differs from these docs, these docs win.
:::

## Ottie at a Glance

```mermaid
flowchart LR
    A["AI Coding Agents / Developers\n(TS & Python SDK, MCP)"] --> B["Ottie Kernel\n(Plugin Host + Step Journal + Locators + Lockfile Healing)"]
    B --> C["Driver Plugins\n(Playwright, agent-desktop, Java Access Bridge, Screenshot, your SAP plugin)"]
    B <--> D["Control Plane (optional)\n(Queues, Human Tasks, Vault, Audit, or Temporal / Airflow)"]
      
```

*One code-first kernel: deterministic automation, AI only by exception, pluggable drivers, durable steps.*
