# Taskwright plan

Taskwright is an open source (Apache-2.0), code-first, AI-native RPA tool. Coding agents write automations as plain Python or TypeScript, a deterministic durable runtime runs them on web, desktop and APIs, and AI is called only to author, to heal a broken step, or for judgement steps that genuinely need it.

This document is the working plan. The research and full design rationale are in the [design report](https://claude.ai/artifact/HujQLyfd1g29rHpnykzamD) (version 2, including the second-opinion review). Work is tracked as GitHub issues, grouped by milestone (one per phase) and labelled by area.

## Principles

1. **Code is the source of truth.** Automations are ordinary files in git, reviewed in pull requests. Any visual view is generated from code.
2. **Deterministic by default, AI by exception.** A healthy run makes zero LLM calls.
3. **APIs before UIs.** UI automation is the fallback, not the identity.
4. **Agent-legible everything.** Errors, traces, selectors and snapshots are structured and compact enough for a model to read.
5. **Local first, cloud optional.** `pip install taskwright`, run on a laptop, scale to a fleet without changing code.
6. **Permissive licence.** Apache-2.0 for the whole core.

## Architecture

| Layer | What it is | Built on |
|---|---|---|
| Authoring | Authoring MCP server for coding agents, recorder to code, CLI | MCP |
| SDK | `@flow`, `@step`, semantic targets, `ai.*`, `human.*`, `secrets.ref` (Python first, TypeScript second) | Pydantic / Zod |
| Runtime | Durable executor with a checkpoint per step, healing engine, policy, secret injector, trace recorder | Postgres (SQLite in dev mode); Temporal adapter later |
| Drivers | Web, desktop, API, documents, vision fallback | Playwright, Terminator (MIT), OpenAPI, self-hosted grounding models |
| Control plane (optional service) | Scheduler, triggers, work queues, machine pool, human task inbox, vault, registry, RBAC, audit | Single binary plus Postgres |

The SDK, runtime and drivers ship as one library that runs locally with no server. The control plane is a separate service for teams that need scheduling, fleets and governance. The runtime starts in-process in Python; a shared daemon is deferred until the TypeScript SDK arrives.

### Key mechanisms

- **Selector lockfile.** Every UI target is stored as a fingerprint (role, name, label, anchors, structural path, attributes, a small visual crop, sibling position) in a git-tracked `taskwright.lock`. Code keeps a readable locator.
- **Post-conditions.** A UI step can declare an expected outcome. A healed step only counts as healed when its post-condition passes.
- **Healing ladder**, cheapest first: (1) alternate fingerprint strategies, (2) structural tree diff, (3) small-model match, (4) self-hosted vision grounding, (5) frontier computer-use with redacted screenshots and a budget, (6) ask a person. A heal never silently rewrites production: it opens a reviewed pull request.
- **`taskwright fix <run-id>`.** Pulls a failed run's trace, rebuilds the failing screen from its snapshot in a sandbox, lets the coding agent patch the code or lockfile, re-runs the step, and opens a pull request.
- **Secrets below the model.** Values are injected by the driver at the moment of typing and masked in screenshots, logs and traces. Models only see references.

## Repository layout (proposed)

```
python/            Python package `taskwright` (SDK, runtime, drivers, MCP server, CLI)
  src/taskwright/
  tests/
typescript/        TypeScript SDK (phase 2)
examples/          Reference automations with tests
docs/              User docs and architecture decision records (docs/adr/)
```

## Roadmap

Phases follow the design report. Durations assume a small core team using coding agents heavily and are estimates, not commitments.

### Phase 0: Foundation spike (weeks 0 to 6)

Repo, tooling, Python SDK skeleton, durable executor on SQLite and Postgres, Playwright web driver, `taskwright dev`, and the authoring MCP server with `snapshot`, `try_step` and `run`.

**Exit:** a coding agent such as Claude Code builds and runs a working web automation end to end from a one-paragraph prompt, and the second run makes zero LLM calls.

### Phase 1: Public alpha (months 2 to 4)

Windows desktop driver on Terminator, API driver from OpenAPI specs, Excel, PDF and email helpers, the lockfile, post-conditions and healing rungs 1 to 3, AI step primitives, trace recorder and replay viewer, built-in vault, snapshot-based test runner, and the first `taskwright fix <run-id>`.

**Exit:** first public alpha on PyPI with 10 reference automations (invoice entry, report download, onboarding and others), each with tests.

### Phase 2: Production fleet (months 4 to 8)

Control plane (scheduler, triggers, work queues with idempotency keys, machine pool, RBAC and audit), human task inbox with live takeover, session and identity vault, PII redaction before model calls, per-flow policies, run-time MCP server, recorder to code, healing pull requests, healing rungs 4 to 6, TypeScript SDK and macOS desktop driver.

**Exit:** a team runs production automations unattended on a fleet, with audit and approvals.

### Phase 3: Ecosystem and scale (months 8 to 14)

Temporal backend, Linux desktop (AT-SPI), SAP GUI, Citrix and terminal drivers, network-to-API promotion, "set up once, fork many" workers, package registry, generated low-code view, process mining and "SOP or video to automation", and a hosted offering as the sustainability model.

**Exit:** a credible open alternative for teams leaving UiPath or Power Automate.

## How work is tracked

- **Milestones:** one per phase.
- **Phase 0 and Phase 1** are broken into concrete issues, each sized for one agent or one engineer in a few days, with acceptance criteria and dependencies.
- **Phase 2 and Phase 3** are epics (`type: epic`), to be broken down when their phase starts.
- **Labels:** `phase: 0` to `phase: 3`, `type: task` / `type: epic`, and `area: *` for the part of the system (sdk, runtime, web, desktop, api, docs-helpers, mcp, healing, traces, security, cli, testing, control-plane, infra, docs, examples).

## Risks

| Risk | Mitigation |
|---|---|
| Desktop driver reliability varies widely across legacy apps | Web first, desktop in phase 1 behind our own driver interface; pywinauto fallback; vision rungs later |
| Healing becomes untrustworthy | Post-conditions on every healed step; every heal goes through a reviewed pull request |
| Breadth of scope for a small project | Strict phase exits; hosted offering planned early for sustainability |
| Licence contamination | Only permissive dependencies in the core; no AGPL (Skyvern, Windmill, OmniParser `icon_detect`) or fair-code (n8n) code |
