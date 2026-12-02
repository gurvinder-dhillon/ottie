---
title: "System Architecture"
---

<Badge type="info" text="Tier 2 · Living Architecture" /> <Badge type="info" text="Audience: Architects, Core Engineers, Security, Contributors" /> <Badge type="info" text="Linked: ADR-001, ADR-002, ADR-003, ADR-004, ADR-005" />

# System Architecture

Taskwright has two planes built on one small TypeScript kernel: a standalone **Automation Kernel** (data plane) that runs flows where the UIs live, and an optional **Control Plane** for queues, schedules, people in the loop and fleets. Everything that varies (drivers, executors, secret stores, hooks) is a plugin under one contract (ADR-003).

## 1. Two Planes, One Kernel

- **Different failure domains and placement:** workers must run where UIs live (Windows VDI, macOS VM, Docker browser sandbox, a developer laptop) and can crash or reboot. The control plane must stay up, hold approvals for days, manage queues and dispatch work to OS-tagged workers.
- **One kernel, one plugin model:** both planes use the same kernel, plugin host and disposal rules. In local development (`taskwright dev`) everything runs in one process with no external infrastructure.
- **Standalone adoption:** teams on Temporal, Airflow, Google ADK, Vitest or Pytest can embed only the Automation Kernel.
- **Phasing:** Phase 0 ships the kernel with a SQLite step journal. The control plane arrives in Phase 3 (see [Roadmap](../sdlc/roadmap.md)).

```mermaid
flowchart TD
    subgraph Surfaces["Consumer Surfaces"]
      TS["TypeScript SDK"]
      PY["Python SDK (generated client, kernel bundled)"]
      MCP["Authoring MCP Server (Claude Code, Cursor, Codex, ADK)"]
      UI["Trace Viewer, later Control Plane UI"]
    end

    subgraph ControlPlane["Control Plane (optional, Phase 3)"]
      Q["Work Queues & Triggers"]
      HITL["Human Task Inbox & Live Takeover"]
      Vault["Session & Identity Vault"]
      Disp["Worker Dispatch & Audit"]
    end

    subgraph Kernel["Automation Kernel (Phase 0+)"]
      Host["Plugin Host (in-process + stdio)"]
      Journal["Step Journal (SQLite → Postgres / Temporal)"]
      Hooks["Hook Pipeline (guards, masking)"]
      Router["Target Router (canHandle)"]
      Loc["Locator Engine + Auto-Wait"]
      Lock["Lockfile + Healing Ladder"]
      Trace["Run Events & Trace Bundle"]
    end

    subgraph Providers["Driver Plugins"]
      PWeb["Playwright (Web / Electron)"]
      PDesk["agent-desktop (macOS first, then Windows / Linux)"]
      PShot["Screenshot / Vision"]
      PJab["Java Access Bridge (Phase 2)"]
      PBYO["Community & private plugins (SAP GUI, mainframe, ERP)"]
    end

    Surfaces --> Kernel
    Surfaces --> ControlPlane
    ControlPlane <-->|"WebSocket / gRPC (in-process in dev)"| Kernel
    Kernel --> Providers
      
```

*Colocated in one process for local development; split across a service and OS workers in production.*

## 2. Fixed Kernel Contracts

Drivers, executors, secret stores and triggers are plugins. Four contracts stay fixed so plugins compose reliably:

1. **Step execution (ADR-004):** `ctx.step()` is journaled and at-least-once, with `check` probes, idempotency keys and post-conditions. `sleep`, `waitForSignal` and `callFlow` join later behind the same contract, so flows behave the same on the built-in journal and on Temporal.
2. **UI node model and locators:** every driver maps native elements into one `UiNode` tree, queried by Playwright-style chained locators (and XPath from Phase 2).
3. **Standard artifacts:** per-flow lockfiles (ADR-005) and trace bundles are uniform across drivers.
4. **Plugin contract and lifecycle (ADR-003):** one `definePlugin` contract; resources registered on disposal stacks and released last-in-first-out; every UI action passes through the hook pipeline (masking, guards) before reaching a driver.

## 3. Author → Run → Heal

```mermaid
sequenceDiagram
    participant Dev as Coding Agent / Dev
    participant Kernel as Taskwright Kernel
    participant Prov as Driver Plugin
    participant Heal as Healer (read-only)
    participant Git as Git: flow + lockfile

    Note over Dev,Prov: 1. Authoring through MCP
    Dev->>Kernel: snapshot / try_step
    Kernel->>Prov: skeleton + drill accessibility tree
    Prov-->>Dev: compact refs (+ optional screenshot)
    Dev->>Git: commit flow code + lockfile

    Note over Kernel,Prov: 2. Production run (no model calls)
    Kernel->>Prov: resolve locator from lockfile + auto-wait
    Prov-->>Kernel: action done, step journaled

    Note over Kernel,Git: 3. UI changed
    Kernel->>Kernel: rungs 1–2: alternate fingerprints, structural diff
    Kernel->>Heal: rungs 3–5: models on redacted input, budgeted
    Heal-->>Kernel: proposed locator
    Kernel->>Kernel: accept only if post-condition passes
    Kernel->>Git: record heal in trace; open pull request (Phase 2)
      
```

*Model reasoning is paid at most once per UI change, never per routine run. Production never rewrites a committed lockfile.*

## 4. Key Mechanisms

- **Selector lockfile:** code keeps a readable locator; the lockfile stores a fingerprint per target (role, name, label, automation id, anchors, structural path, attributes, optional masked visual crop). See ADR-005.
- **Post-conditions:** a state-changing step declares its expected outcome. A healed step only counts as healed when its post-condition passes.
- **Healing ladder**, cheapest first: alternate fingerprints, structural diff, small-model match, self-hosted vision grounding, budgeted frontier model on a redacted screenshot, then a person.
- **`taskwright fix <run-id>`:** pulls a failed run's trace, rebuilds the failing screen from its snapshot, lets the coding agent patch code or lockfile, re-runs the step and opens a pull request.
- **APIs before UIs:** API steps (from OpenAPI) and network-to-API promotion turn UI clicks into direct calls whenever a stable API exists. UI automation is the fallback, not the identity.

## 5. Composing Code Steps and AI Steps

Every execution unit (a deterministic step, a reusable sub-flow, or an AI step such as `ai.extract`) writes to the same run event log. Because deterministic steps and AI turns share one journal, crash recovery, trace replay and live viewing work the same for both. AI steps are explicit in code and counted in the run's model-call metric.

## 6. Security by Architecture

Full detail in the [Threat Model](threat-model.md).

### Read-only healer

The healer and any untrusted helper receive only observation capabilities (snapshot, screenshot). Secret stores and write actions are not passed in, so they cannot be reached (ADR-003).

### Secrets below the model

Flows hold secret references. The driver resolves the value at the moment of typing; values are masked in logs, traces, snapshots and lockfiles.

### Redaction before any model call

When a model is used, sensitive fields, patterns and policy-tagged regions are masked first; per-flow policy can forbid external models.

### Leak-free disposal

Browser contexts, desktop handles, sidecars and streams register on disposal stacks; out-of-process plugins are cleaned up by terminating their process tree. Verified by chaos tests.

## 7. Package Boundaries

See [ADR-002](adr/ADR-002-initial-repo-structure.md) for the proposed monorepo layout.

```mermaid
flowchart LR
    SDK["SDKs & CLI\n(sdk-ts, sdk-python, cli, mcp)"] --> Core["Kernel\n(core, journal, locators, lockfile)"]
    CP["Control Plane\n(Phase 3)"] --> Core
    Core --> Proto["Protocol\n(schemas, plugin contract, TCK)"]
    Proto --> FirstParty["First-party plugins\n(playwright, agent-desktop, screenshot)"]
    Proto --> Community["Community / private plugins\n(sap-gui, mainframe, vaults)"]
      
```

*One-way dependencies: plugins depend only on the protocol package, never on kernel internals.*
