---
title: "Threat Model"
---

<Badge type="info" text="Tier 2 · Living Architecture" /> <Badge type="tip" text="Version 0 · Accepted (Phase 0 scope, 2026-12-01)" /> <Badge type="info" text="Audience: Security, Architects, Core Engineers" />

# Threat Model (v0)

What Ottie must protect, from whom, and how. Version 0 covers what Phase 0 ships: an MCP server that can control a live browser and desktop, third-party plugin processes, and secrets used during runs. It is extended before healing (Phase 2) and the control plane (Phase 3) ship.

## 1. Assets

- **Secrets**: passwords, PINs, tokens and session cookies used by flows.
- **Business data on screen**: personal data, financial records, anything visible in snapshots, screenshots and traces.
- **The machine the worker runs on**: its desktop session, files and network access.
- **The repository**: flows and lockfiles that run unattended in production.

## 2. Threats and Controls

| ID | Threat | Control | Phase |
| --- | --- | --- | --- |
| `T1` | **Secrets reach a model, log, trace or lockfile.** | Flows hold secret *references* only. The driver resolves the value at the moment of typing. Values are masked in logs, traces, snapshots and screenshots; fields typed with a secret are marked sensitive and never cropped into lockfiles. A test scans all artifacts for injected secret values. | PH0 (refs + masking), PH1 (vault) |
| `T2` | **The authoring MCP server is driven by someone or something other than the developer** (another local process, a malicious web page, a prompt-injected agent). | stdio transport only by default (no listening port). Optional HTTP transport binds to localhost with a per-session token. MCP tools act only on targets the developer allow-lists for the session; state-changing actions outside `try_step` need confirmation. The same applies to the CLI's authoring commands (`ottie snapshot`, `ottie try`, #225): their allow-list is only `authoring` in `ottie.config.json`, never a flag; their session process listens on a Unix socket in a 0700 folder (a named pipe on Windows), never a port, and checks a per-session token. | PH0 |
| `T3` | **Prompt injection from screen content**: text on a page tells the agent or healer to do something else. | Snapshots sent to models label page text as untrusted data. The healer runs with read-only capabilities (ADR-003) and may only propose a locator, which must pass the step's post-condition (ADR-005). Heals never run new actions. | PH0 (labelling), PH2 (healer) |
| `T4` | **A malicious or compromised plugin.** stdio plugins run arbitrary code with the worker's permissions. | Plugins are explicit entries in config, pinned by version and checksum. No auto-install from flows. Documentation states plainly that plugins are trusted code. Registry badges (PH4) show provenance, not safety. | PH0 (pinning), PH1 (SBOMs, scan, checksums and attestations of our own releases: PH1-T23), PH4 (registry) |
| `T5` | **Personal data leaves the machine** in screenshots or trees sent to external models. | No model calls on the happy path. When a model is used, redaction runs first (sensitive fields, patterns, policy-tagged regions), per-flow policy can forbid external models, and local models are supported. Regex redaction alone is not treated as sufficient. | PH1 (policy), PH2 (redaction) |
| `T6` | **An automated heal changes production behaviour** without review. | Production never rewrites committed lockfiles; heals become pull requests from a bot with write access limited to branches, never to the default branch. | PH2 |
| `T7` | **Duplicate side effects after a crash** (double payment, duplicate record). | Step execution contract (ADR-004): journaled results, `check` probes, idempotency keys, and pause-for-a-person by default for state-changing UI steps. | PH0 |
| `T8` | **Unattended worker sessions are exposed** (unlocked desktop, stored auto-logon credentials). | Documented hardening for unattended workers; credentials for auto-logon held in the OS credential store or vault plugin; live takeover requires authenticated operators with audit. | PH3 |
| `T9` | **Ottie's Java agent runs inside the automated app** (PH2-T05), so a flaw in it, or another local process posing as Ottie or as the agent, could read or drive the app. | The agent only connects out: the app never listens on a socket. It accepts only a literal loopback address and authenticates with a one-time token passed in the environment, not on the command line. It loads no code, writes nothing to disk, never logs field values, never returns a password field's text, and paints screenshots of its own app only. If it fails, the app still starts. It is loaded only into apps Ottie launches. Tests cover the refusals, the masking and the absence of written files (G-S07). | PH2 |

## 3. Out of Scope for v0

- Multi-tenant isolation in the control plane (Phase 3).
- Hardware-backed key storage and external vault adapters (Phase 3–4).
- Bypassing CAPTCHAs or bot detection: Ottie will not build this; such screens go to a person.

## 4. Proof

Each control above maps to at least one automated test listed in [Testing & Proof](../sdlc/testing-and-proof.md). A control without a test is treated as not implemented.
