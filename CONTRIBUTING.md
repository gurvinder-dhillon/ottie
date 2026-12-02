# Contributing to Taskwright

Thank you for your interest in contributing to Taskwright! Read `AGENTS.md` and `docs/sdlc/testing-and-proof.html` before starting work.

## Core Principles

1. **Work from a GitHub issue.** All work is tracked in GitHub issues titled `<roadmap-id>: <title>` (e.g. `PH0-T02: Protocol package`). Open an issue before starting untracked work.
2. **Reuse before building — and respect licences.** Check `docs/architecture/reference-libraries.html` and the issue's **Reference / reuse** section first. Only permissive licences (Apache-2.0, MIT, BSD, ISC) are allowed in core; copyleft tools (AGPL, GPL, SSPL) are study-only or optional out-of-process plugins. Any adapted code must retain copyright, include an SPDX header, and add a `THIRD_PARTY_NOTICES.md` entry.
3. **Follow the threat model.** Never commit secrets, raw screenshots/snapshots of personal apps, or unmasked credentials. See `docs/architecture/threat-model.html`.

## Definition of Done

Nothing is done until it is tested, and nothing is claimed until it is proven (`docs/sdlc/testing-and-proof.html`):

1. **Acceptance checks are concrete** before work starts (Given / When / Then, or a named test).
2. **Automated tests** cover the change (unit tests for logic, integration/TCK tests for providers and runtime).
3. **CI is green** on every OS the change claims to support (`ubuntu-latest` on every PR; macOS desktop tests run locally with report + screen recording attached; Windows via budgeted `workflow_dispatch` runs).
4. **Proof is linked in the PR and issue**: CI run URL plus relevant artifacts (test output, trace bundle, recording, or benchmark numbers).
5. **Docs updated** if a contract, capability, or decision changed, and `node scripts/check-docs.mjs` passes.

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
- Respect the CI budget: never add hosted macOS jobs or unguarded Windows push/PR triggers.
