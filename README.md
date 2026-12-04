# Taskwright

[![ci](https://github.com/gurvinder-dhillon/taskwright/actions/workflows/ci.yml/badge.svg)](https://github.com/gurvinder-dhillon/taskwright/actions/workflows/ci.yml)
[![docs](https://github.com/gurvinder-dhillon/taskwright/actions/workflows/docs.yml/badge.svg)](https://github.com/gurvinder-dhillon/taskwright/actions/workflows/docs.yml)
[![licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)

Open source (Apache-2.0), code-first, AI-native RPA. Coding agents write automations as plain TypeScript or Python. A deterministic, durable runtime runs them across web, desktop and APIs. AI is used only:

- to author an automation;
- to heal a broken step;
- for steps that genuinely need judgement.

**Status: pre-alpha.** Phase 0, the walking skeleton, is complete. A coding agent authors a flow across a browser and a macOS app through MCP; the flow runs deterministically with zero model calls, survives a crash without repeating a step, and keeps secrets out of every artifact. The exit suite in `examples/hybrid-web-desktop` proves it. Phase 1, the developer alpha, is nearly built: the Python SDK, healing, traces and `taskwright fix`, AI steps, API steps from OpenAPI, documents, plugin hooks, the encrypted vault and keychain, `taskwright test`, ten reference automations in both languages, and the release supply chain (SBOMs, scan, checksums). Still to come: the project's published name, the alpha release on npm and PyPI, the quickstart docs, desktop on Windows and Linux, and the screenshot fallback. The exit suite in `examples/phase1-exit` prints what is left on every CI run. Nothing is published yet.

## Repository layout

| Folder      | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/` | TypeScript packages, in one workspace: `protocol` (the public contracts), `core` (the kernel), `sdk-ts` (`@taskwright/sdk`, the API for writing flows), `journal` (durable steps), `locators`, `lockfile` (selector fingerprints and healing), `trace` (trace bundles and the viewer), `imaging` (screenshot crops and masks), `cli`, `mcp` (the authoring MCP server), `playwright-test`, `provider-tck`, and `create-taskwright` (templates for packs and plugins). |
| `plugins/`  | First-party plugins on the public contracts: the Playwright and agent-desktop drivers; secrets (environment, encrypted vault, OS keychain); model providers for AI steps (the AI SDK, coding-agent CLIs); the LiteParse documents provider; OpenTelemetry export; and the Excel, email, OpenAPI and documents packs.                                                                                                                                                  |
| `python/`   | Python packages: `taskwright`, the Python SDK (flows in Python on the same kernel), and `taskwright-plugin`, the standard-library helper for writing plugins in Python.                                                                                                                                                                                                                                                                                               |
| `fixtures/` | Test fixtures: a local web portal (with UI mutations for healing tests) and a native macOS app.                                                                                                                                                                                                                                                                                                                                                                       |
| `examples/` | Tested examples: packs and plugins generated from the templates (`greetings-pack`, `notes-driver`), ten reference automations in TypeScript and Python (`reference/`), the Phase 0 and Phase 1 exit suites, the orchestrator adapters and a Python plugin.                                                                                                                                                                                                            |
| `docs/`     | The documentation portal: vision, architecture, ADRs, roadmap and the testing rules.                                                                                                                                                                                                                                                                                                                                                                                  |
| `scripts/`  | Repository checks (docs, packages, templates), the release supply chain (SBOMs, scan, checksums) and the roadmap generator.                                                                                                                                                                                                                                                                                                                                           |
| `spikes/`   | Time-boxed experiments behind the gate decisions. Each is removed when production code replaces it.                                                                                                                                                                                                                                                                                                                                                                   |

## Develop

You need Node 22+, pnpm (the version is pinned in `package.json`), and uv for the Python packages.

```bash
pnpm install && pnpm build && pnpm test      # TypeScript packages and examples
uv sync --all-packages && uv run pytest      # Python packages
pnpm new pack my-pack                        # a new activity pack from a template (or: driver-plugin)
```

To install and use it rather than develop it, see the [Install guide](docs/guides/install.md); `taskwright doctor` checks the machine.

[AGENTS.md](AGENTS.md) lists every check that CI runs, and the rules for humans and coding agents.

## Extend it

Everything is a plugin built on the public contracts in `@taskwright/protocol` (ADR-006). There are three kinds:

- **Services:** replaceable components such as documents, executors and secrets.
- **Activities:** business steps with typed input and output.
- **Drivers:** new kinds of targets.

Plugins run in-process (TypeScript) or as a separate process over stdio (Python or any language). Adding one never needs a change to the core.

## Documentation

The docs are a VitePress site built from the Markdown in [`docs/`](docs/index.md): `pnpm docs:dev` serves it locally. Good starting points:

- [Product Vision](docs/strategy/product-vision.md)
- [System Architecture](docs/architecture/system-architecture.md) and the [ADRs](docs/architecture/adr/)
- [Phased Roadmap](docs/sdlc/roadmap.md)
- [Testing & Proof](docs/sdlc/testing-and-proof.md): our Definition of Done

## How we work

- Work is tracked in **GitHub Issues**, with one milestone per phase. Every issue title starts with its roadmap ID.
- **Everything we build is tested, and every closed issue links its proof** (a CI run, test output, trace or recording).
- See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).
