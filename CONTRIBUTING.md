# Contributing to Ottie

Thank you for your interest in contributing to Ottie! Read `AGENTS.md` and `docs/sdlc/testing-and-proof.md` before starting work.

## Core Principles

1. **Work from a GitHub issue.** All work is tracked in GitHub issues titled `<roadmap-id>: <title>` (e.g. `PH0-T02: Protocol package`). Open an issue before starting untracked work.
2. **Reuse before building — and respect licences.** Check `docs/architecture/reference-libraries.md` and the issue's **Reference / reuse** section first. Only permissive licences (Apache-2.0, MIT, BSD, ISC) are allowed in core; copyleft tools (AGPL, GPL, SSPL) are study-only or optional out-of-process plugins. Any adapted code must retain copyright, include an SPDX header, and add a `THIRD_PARTY_NOTICES.md` entry.
3. **Follow the threat model.** Never commit secrets, raw screenshots/snapshots of personal apps, or unmasked credentials. See `docs/architecture/threat-model.md`.

## Definition of Done

Nothing is done until it is tested, and nothing is claimed until it is proven (`docs/sdlc/testing-and-proof.md`):

1. **Acceptance checks are concrete** before work starts (Given / When / Then, or a named test).
2. **Automated tests** cover the change (unit tests for logic, integration/TCK tests for providers and runtime).
3. **CI is green** on every OS the change claims to support (`ubuntu-latest` on every PR; macOS desktop tests run locally with report + screen recording attached; Windows via budgeted `workflow_dispatch` runs).
4. **Proof is linked in the PR and issue**: CI run URL plus relevant artifacts (test output, trace bundle, recording, or benchmark numbers).
5. **Docs updated** if a contract, capability, or decision changed, and `node scripts/check-docs.mjs` passes.

## Repository layout

| Folder      | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/` | TypeScript packages, in one workspace: `protocol` (the public contracts), `core` (the kernel), `sdk-ts` (`@ottie-ai/sdk`, the API for writing flows), `journal` (durable steps), `locators`, `lockfile` (selector fingerprints and healing), `trace` (trace bundles and the viewer), `imaging` (screenshot crops and masks), `cli`, `mcp` (the authoring MCP server), `playwright-test`, `provider-tck`, and `create-ottie` (templates for packs and plugins). |
| `plugins/`  | First-party plugins on the public contracts: the Playwright and agent-desktop drivers; secrets (environment, encrypted vault, OS keychain); model providers for AI steps (the AI SDK, coding-agent CLIs); the LiteParse documents provider; OpenTelemetry export; and the Excel, email, OpenAPI and documents packs.                                                                                                                                           |
| `python/`   | Python packages: `ottie`, the Python SDK (flows in Python on the same kernel), and `ottie-plugin`, the standard-library helper for writing plugins in Python.                                                                                                                                                                                                                                                                                                  |
| `fixtures/` | Test fixtures: a local web portal (with UI mutations for healing tests) and a native macOS app.                                                                                                                                                                                                                                                                                                                                                                |
| `examples/` | Tested examples: packs and plugins generated from the templates (`greetings-pack`, `notes-driver`), ten reference automations in TypeScript and Python (`reference/`), the Phase 0 and Phase 1 exit suites, the orchestrator adapters and a Python plugin.                                                                                                                                                                                                     |
| `docs/`     | The documentation portal: vision, architecture, ADRs, roadmap and the testing rules.                                                                                                                                                                                                                                                                                                                                                                           |
| `scripts/`  | Repository checks (docs, packages, templates), the release supply chain (SBOMs, scan, checksums) and the roadmap generator.                                                                                                                                                                                                                                                                                                                                    |
| `spikes/`   | Time-boxed experiments behind the gate decisions. Each is removed when production code replaces it.                                                                                                                                                                                                                                                                                                                                                            |

## How Ottie is extended

Everything is a plugin built on the public contracts in `@ottie-ai/protocol` (ADR-006). There are three kinds:

- **Services:** replaceable components such as documents, executors and secrets.
- **Activities:** business steps with typed input and output.
- **Drivers:** new kinds of targets.

Plugins run in-process (TypeScript) or as a separate process over stdio (Python or any language). Adding one never needs a change to the core.

## Local Development Setup

Prerequisites:

- Node.js 22+ and `pnpm` 10+
- Python 3.11+ and `uv`

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
node scripts/check-docs.mjs

# Python workspace
uv sync --all-packages
uv run pytest
```

## Git, Branches & Pull Requests

- Branch from `main`, one branch per issue: `<type>/<issue-id>-<slug>` (e.g. `feat/ph0-t02-protocol`, `fix/123-stale-ref`).
- Use Conventional Commits (`feat`, `fix`, `docs`, `test`, `chore`, `refactor`) with roadmap ID scope where helpful.
- Fill out the PR template including the **Proof** section.
- Open the PR as a draft while it is still changing: drafts run no CI. Mark it ready for review once the local suite passes; that starts the one `ci` job, which runs only the parts your changes need.
- Respect the CI budget: never add hosted macOS jobs or unguarded Windows push/PR triggers.
