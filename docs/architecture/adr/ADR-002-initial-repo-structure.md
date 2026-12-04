---
title: "ADR-002: Initial Proposed Repo Structure"
---

<Badge type="info" text="ADR-002" /> <Badge type="tip" text="Status: Accepted (2026-12-01)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" />

# ADR-002: Initial Proposed Monorepo & Package Boundaries

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Captures the initial proposed repository structure and package boundaries for `taskwright` so core modules, providers, orchestrators, SDKs, and documentation evolve cleanly without circular dependencies.

::: info Why This Lives in an ADR
Hand-written file trees inside living product docs go stale quickly once active coding begins. Placing the initial proposed layout in **ADR-002** preserves the structural rationale permanently without misleading readers later—while [System Architecture](../system-architecture.md) maintains only the high-level package boundary diagram.
:::

## 1. Proposed Monorepo Layout

```
taskwright/                             # [P0] = created in Phase 0; others when their phase starts
├── pnpm-workspace.yaml                 # [P0] TypeScript workspace (pnpm + Turborepo)
├── package.json                        # [P0]
├── pyproject.toml                      # [P0] Python workspace (uv) for the Python plugin helper, later the SDK
├── taskwright.config.ts                # [P0] example: plugins (pinned by version + checksum), secrets, targets
│
├── docs/                               # [P0] HTML documentation portal (this site)
├── scripts/check-docs.mjs              # [P0] docs checker, run in CI
├── spikes/                             # Gate: reproducible spike code (agent-desktop, journal, wheel, macOS CI)
│
├── packages/                           # CORE (Apache 2.0)
│   ├── protocol/                       # [P0] @taskwright/protocol — UiNode, DriverProvider, plugin contract, JSON-RPC schemas
│   ├── core/                           # [P0] @taskwright/core — kernel, plugin host (in-process + stdio), router, hooks, disposal
│   ├── journal/                        # [P0] @taskwright/journal — step journal (SQLite; Postgres in P3), ADR-004
│   ├── locators/                       # [P0] @taskwright/locators — chained locators, auto-wait (XPath in P2)
│   ├── lockfile/                       # [P0] @taskwright/lockfile — per-flow lockfiles (ADR-005); healing rungs from P1
│   ├── mcp/                            # [P0] @taskwright/mcp — authoring MCP server (snapshot, try_step, run)
│   ├── sdk-ts/                         # [P0] @taskwright/sdk — public TypeScript SDK
│   ├── cli/                            # [P0] @taskwright/cli — init | run | runs | dev  (fix, test, trace in P1)
│   ├── provider-tck/                   # [P0] @taskwright/provider-tck — conformance suite for all driver plugins
│   ├── trace/                          # P1 — trace bundle writer and viewer
│   └── recorder/                       # P2 — recorder to code, network-to-API promotion
│
├── python/                             # PYTHON (uv workspace)
│   ├── taskwright-plugin/              # [P0] helper for Python stdio plugins
│   ├── taskwright/                     # P1 — Python SDK, client generated from protocol, kernel bundled in wheel
│   ├── taskwright-airflow/             # P4 — Airflow operator
│   └── provider-java-jab/              # P2 — Java Access Bridge sidecar (32/64-bit)
│
├── plugins/                            # FIRST-PARTY PLUGINS (depend on @taskwright/protocol only)
│   ├── provider-playwright/            # [P0] web and Electron
│   ├── provider-agent-desktop/         # [P0] macOS; Windows and Linux in P1
│   ├── provider-screenshot/            # P1 — capture + coordinate fallback; model grounding in P2
│   ├── secrets-env/                    # [P0] environment-backed secret refs
│   ├── vault-local/                    # P1 — encrypted local vault / OS keychain
│   ├── executor-temporal/              # P4 — Temporal executor (must pass ADR-004 contract suite)
│   └── hitl-slack/                     # P3 — reference human-approval plugin
│
├── fixtures/                           # [P0] apps we control, used by tests
│   ├── web/                            # [P0] local fixture site
│   ├── macos-app/                      # [P0] macOS desktop fixture
│   ├── windows-winforms/               # P1 — Windows desktop fixture
│   └── java-swing/                     # P2
│
├── apps/                               # P3 — control plane service and web UI
│   ├── control-plane/
│   └── studio-web/
│
└── examples/                           # runnable examples, each with tests
    ├── hybrid-web-desktop/             # [P0] the Phase 0 exit flow
    └── python-plugin/                  # [P0] reference Python stdio plugin
```

## 2. Strict Package Boundary & Dependency Rules

1. **`packages/protocol` has zero runtime dependencies** beyond schema validation (Zod). It is the contract boundary shared by core, plugins, Python SDK, and community repos.
2. **Plugins NEVER import `packages/core` internals:** Every folder under `plugins/` and `python/provider-*` depends strictly on `@taskwright/protocol` (or `taskwright-plugin`) so third-party community plugins have the exact same privileges as first-party plugins.
3. **Data Plane vs. Control Plane isolation:** `packages/sdk-ts`, `packages/core`, and `plugins/provider-*` NEVER depend on `apps/control-plane`—guaranteeing the Automation Kernel remains 100% embeddable standalone in Airflow, Temporal, CI, or Google ADK.
4. **AGPL quarantine:** No package inside this repository may depend on an AGPL library directly. Any AGPL grounding backend (e.g., OmniParser) is configured purely as an optional external HTTP/stdio endpoint.

## 3. Build & Tooling Conventions

- **TypeScript Workspace:** `pnpm` + `Turborepo`, strict TypeScript, `Vitest` for unit & TCK tests.
- **Python Workspace:** `uv` + `Pytest` + `Pydantic v2`, keeping Python packages light and cleanly publishable to PyPI.
- **Cross-OS CI Matrix:** GitHub Actions on `ubuntu-latest` for every PR (unit tests, Provider TCK, web fixtures, docs check); macOS desktop tests run locally on a developer Mac with attached evidence (G-S04); hosted Windows only via manual `workflow_dispatch` under the CI budget. See [Testing & Proof](../../sdlc/testing-and-proof.md).
- **Tests live next to code:** every package has its own tests; fixture apps live in `fixtures/` and are built in CI.
