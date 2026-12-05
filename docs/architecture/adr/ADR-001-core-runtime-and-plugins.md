---
title: "ADR-001: Core Runtime & Plugin Spine"
---

<Badge type="info" text="ADR-001" /> <Badge type="tip" text="Status: Accepted (language decision)" /> <Badge type="info" text="Amended by ADR-003" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" />

# ADR-001: TypeScript Cordis Spine, Pi-Style Extensions & Polyglot Driver Boundary

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Defines the core implementation language, internal plugin container, user extension model, and native driver integration boundary for Taskwright.

::: warning Amendment — 2026-12-01
**Still in force:** decision 1 (TypeScript core, Playwright model) and decision 4 (consume Playwright and `agent-desktop` behind the `DriverProvider` contract, no forking). The core language was re-reviewed with the alternatives below and confirmed: Playwright for Python itself drives a Node engine, and Python plugins run out-of-process whatever the core language is.

**Replaced by ADR-003:** decisions 2 (Cordis spine), 3 (Pi-style extensions as a separate system) and 5 (a separate driver protocol) are merged into one plugin contract with in-process and stdio hosts. Cordis is no longer a dependency.

**Added:** the Python SDK is generated from the protocol schemas and ships with the kernel bundled inside the wheel (spike G-S03); it is part of the first public release. `agent-desktop` is pending spike G-S01. The latency figures in section 3 are estimates until a benchmark in the repo reproduces them.
:::

::: tip Gate Evidence Update — 2026-12-01 (G-S01 & G-S03)
**Desktop driver confirmed (G-S01, #60):** `vercel-labs/agent-desktop` 1.4.0 passed 11/11 checks on macOS (local) and 14/14 checks on Windows (CI run 46809093332), driving apps without taking focus. The kernel will invoke its **CLI** rather than its C FFI library (process start is ~6 ms on macOS and ~20 ms on Windows). Measured warm latencies replace the estimates in section 3: snapshot ~170 ms (macOS) / ~128 ms (Windows), click ~432 ms (macOS) / ~455 ms (Windows), first snapshot after launch ~2,300 ms (macOS) / ~244–313 ms (Windows). Role and text normalization (e.g., `textfield` across TextEdit and Notepad, and stripping invisible left-to-right marks from Calculator's display) belongs in the Provider TCK.

**Python wheel delivery confirmed (G-S03, #61):** Option A (Node SEA kernel bundled inside per-platform wheels: 39–55 MB, well under PyPI's 100 MB limit; warm `hello()` start-up 21–52 ms; macOS signing and Windows Mark-of-the-Web checks passed) is selected, keeping `TASKWRIGHT_KERNEL` for air-gapped or managed-Node overrides. Signing, notarization, SBOM and Node patching are tracked in PH1-T23 (#77).
:::

::: warning Amendment — 2026-12-03: the Python SDK uses the kernel installed from npm (maintainer decision)
**Replaces the Python-delivery part of the G-S03 update above.** The Python SDK does **not** bundle Node or the kernel in its wheels. It starts the kernel from the Taskwright CLI installed from npm, the same package JavaScript users install, so Playwright and agent-desktop reach Python users exactly as they reach JavaScript users.

- **Requirements:** Node.js 22.13 or later (the kernel uses `node:sqlite`), and the CLI from npm.
- **Finding the kernel:** the SDK looks for `taskwright` on PATH. `TASKWRIGHT_KERNEL` still points it at a specific kernel, for managed or offline machines.
- **When the kernel is missing:** the SDK names the exact install commands, and `taskwright doctor` checks a machine and prints the fix for anything missing.
- **Installing:**
  - **Manual:** a documented install, one step at a time.
  - **Offline:** an internal npm mirror, or pre-downloaded packages.
  - **One-line script:** an install script for macOS, Linux and Windows. It does only what the manual steps do, and never installs Node without consent (PH1-T43).

Why: bundling meant building our own Node executable for each platform, packing Playwright and agent-desktop into it, and owning every Node security update (PH1-T23). Requiring Node plus the CLI ships nothing we have to rebuild or patch. Node from PyPI (`nodejs-wheel-binaries`) and downloading Node at run time (`nodeenv`) were considered and not chosen: the first relies on one unofficial upstream, and the second downloads outside pip.

The G-S03 spike (`spikes/python-delivery`) is deleted under the spike lifecycle rule; its code and results remain in git history.
:::

::: info Spike removed (2026-12-02)
The G-S01 spike (`spikes/agent-desktop`) was deleted under the spike lifecycle rule. Its production replacement is `plugins/provider-agent-desktop` (PH0-T08, #18). The spike's code and results remain in git history, at commit `0c9fad9` on `main`.
:::

## 1. Context

Taskwright must deliver:

- Cross-platform automation across Web, macOS, Windows, Linux, Legacy Java Swing, and Vision/Screenshots inside a single workflow.
- Maximum extensibility so enterprise users and community contributors can build custom plugins (such as SAP GUI Scripting, CyberArk vaults, or Slack HITL gates) without waiting on core maintainers.
- First-class ergonomics for both **TypeScript** and **Python** developers (the primary languages of modern RPA, QA, and AI agent builders), while matching the founding team's strengths (TS + Python, non-Rust).
- Deterministic lifecycle cleanup for heavy OS resources (browser contexts, desktop handles, VNC streams, sidecars) and strong security boundaries for AI self-healing.

## 2. Decision

1. **Core Runtime Language: TypeScript (Node.js / Bun)** — following Microsoft Playwright's proven architecture (single TS core runtime + thin multi-language RPC clients, starting with Python).
2. **Internal Plugin Spine: Cordis (MIT)** — mounts core services (`ctx.web`, `ctx.desktop`, `ctx.vision`, `ctx.executor`, `ctx.vault`, `ctx.hitl`, `ctx.trace`) with explicit DI (`inject`), scoped security forks, and automatic LIFO cleanup (`ctx.effect`).
3. **User-Facing Extension DX: Pi-Style 1-File Extensions** — exposes a zero-ceremony hook API (`beforeAction`, `afterAction`, `onSelectorFail`, `registerTool`) with live `/reload`, shielding everyday users from Cordis internals.
4. **Native OS Drivers via Dependency (Zero Forking):** Consume **Playwright** natively and **`vercel-labs/agent-desktop`** via its prebuilt native FFI/CLI binary strictly behind our stable `DriverProvider` interface.
5. **Polyglot Plugin Protocol: JSON-RPC 2.0 over `stdio`** — enables out-of-process plugins in **Python** (e.g., SAP `win32com`, 32/64-bit Java JAB, Document AI) or any other language with identical capabilities to in-process TS plugins.

## 3. Why TypeScript Does NOT Sacrifice Practical RPA Speed

| Operation | Typical Latency | Executed By |
| --- | --- | --- |
| Target web/desktop application UI render | 200 – 5,000 ms | Target App |
| OS Accessibility tree traversal (UIA / AX / AT-SPI) | 10 – 80 ms | **Rust** (prebuilt `agent-desktop-ffi`) |
| Browser CDP / DOM interaction | 5 – 30 ms | **C++ / TS** (Playwright) |
| Screenshot capture & encoding | 15 – 40 ms | **Native binary** |
| Kernel locator / XPath evaluation on 2,000-node tree | 0.5 – 2 ms (TS) vs ~0.2 ms (Rust) | Taskwright Kernel |

Because heavy OS accessibility and browser work already runs in prebuilt Rust/C++ binaries, the delta between a TypeScript kernel and a Rust kernel (`cordis-rs`) is ~1 ms per step—negligible compared to real UI latency—while unlocking **massively higher contributor velocity, native Playwright integration, and seamless AI coding agent authorship**.

## 4. Alternatives Considered

- **Option A — Fork `mediar-ai/terminator` in Rust:** Rejected because maintaining a fork of OS-level Rust accessibility drivers adds high merge overhead, restricts contributors to Rust, and creates Windows-first imbalance on Linux/macOS.
- **Option B — Pure Rust Microkernel on `dshbox/cordis-rs`:** Strong technical merits (single static binary), deferred/rejected for v1 because core team and RPA ecosystem are TS/Python-native; our JSON-RPC/FFI boundary keeps future Rust optimization of hot modules (e.g., XPath evaluator) completely possible without changing public contracts.
- **Option C — Pure Python Core:** Rejected because Playwright's native engine, Cordis, Pi-style TS extensions, and modern web control planes are TypeScript-first; instead, Python receives a first-class thin SDK (Playwright model) plus native Python plugin authoring over JSON-RPC/stdio.

## 5. Consequences

- **Positive:** Zero Rust learning curve for core & community; single-language kernel + web UI; instant Python compatibility for SAP/COM/PyJAB/Airflow/Google ADK; zero fork debt against upstream drivers.
- **Trade-offs to manage:** Enterprise desktop workers need a bundled Node/Bun runtime (solvable via single-file executable packaging or slim Docker/installer packages); native FFI bindings to `agent-desktop-ffi` must be pinned and verified in CI across macOS, Windows, and Linux.
