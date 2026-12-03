---
title: "Testing & Proof"
---

<Badge type="info" text="Tier 3 · SDLC Rules" /> <Badge type="danger" text="Non-negotiable" /> <Badge type="info" text="Audience: Everyone who builds Taskwright, including AI coding agents" />

# Testing & Proof

Taskwright's promise is deterministic, trustworthy automation. We hold our own work to the same standard: **nothing is done until it is tested, and nothing is claimed until it is proven.**

::: warning The rule
Every change ships with automated tests. Every issue closes with linked evidence. Every phase exit is an automated test in CI, not a demo.
:::

## 1. Definition of Done (every issue and pull request)

1. **Acceptance criteria are written as checks** before work starts (Given / When / Then, or a named test).
2. **Automated tests** cover the change: unit tests for logic, integration tests against fixture apps for drivers and runtime behaviour.
3. **CI is green** on every OS the change claims to support.
4. **Proof is linked in the issue or PR**: the CI run, plus the relevant artifact (test output, trace bundle, screenshot or screen recording for UI behaviour, benchmark numbers for performance claims).
5. **Docs updated** if a contract, capability or decision changed, and `node scripts/check-docs.mjs` passes.

A pull request that says "works on my machine" without evidence is not ready for review.

## 2. Test Layers

| Layer | What it proves | Runs |
| --- | --- | --- |
| **Unit** | Locator parsing and matching, journal logic, lockfile serialization, redaction. | Every PR (Linux CI) |
| **Provider TCK** | Every driver plugin (first-party or community, in-process or stdio) behaves to the protocol: node normalization, stale refs, timeouts, disposal. | Every PR touching a provider (Linux CI; desktop providers on their OS per the CI budget); weekly against latest upstream Playwright on Linux |
| **Contract suites** | Executors satisfy ADR-004 (crash and resume); lockfiles satisfy ADR-005 (round-trip, masking). | Every PR |
| **Fixture-app integration** | Real flows against apps we control: a local web fixture site, and small desktop fixture apps (a macOS app first, then WinForms on Windows and a Linux app, a Java Swing app for JAB). | Web: every PR in Linux CI. Desktop: on the target OS per the CI budget |
| **Mutation (healing)** | Fixture apps can be "broken" on purpose (renamed button, moved field, new layout). Healing must recover with the post-condition passing, or fail loudly. | Every PR touching healing |
| **Chaos** | Killing workers and plugins at random points leaves no leaked processes and never repeats a completed step. | Weekly on Linux; desktop chaos tests on macOS locally |
| **Security** | Each threat-model control has a test (for example, scanning all artifacts for injected secret values). | Every PR |
| **Agent evals** | A coding agent builds flows through MCP from fixed prompts. LLM output varies, so these are tracked as success rates over a benchmark set, not as a pass/fail gate. | Nightly / before releases; results published |

## 3. Phase Exit Proofs

Each phase in the [Roadmap](roadmap.md) ends with an **exit test**: an automated suite in CI whose green run is the evidence that the phase is complete. The exit test is written at the start of the phase, fails until the work is done, and its passing CI run is linked from the phase milestone in GitHub.

## 4. Rules for Claims

- Performance numbers in docs (for example the latency table in ADR-001) are hypotheses until a benchmark in the repo reproduces them; the doc links the benchmark once it exists.
- "Supported" for an OS, app type or plugin means a test in CI covers it. Anything else is "experimental".
- "Zero LLM calls" is asserted by counting model calls in the run's event log, not by inspection.

## 5. CI Matrix and Budget

::: warning Budget rules (lowest GitHub plan)
- Pull requests run on `ubuntu-latest` only. Every job sets `timeout-minutes`, uses cancel-in-progress concurrency and path filters.
- **No re-runs on `main` after a merge** (maintainer decision, 2026-12-03). The pull request's run is the check, and `main` is not monitored. A maintainer can still run any workflow on `main` by hand (`workflow_dispatch`).
- **One push per pull request where possible,** after the full local suite has passed. Every push re-runs every matching job.
- Hosted **macOS** runners are not used (10× minutes). No self-hosted runners either (maintainer decision, G-S04). macOS desktop tests run locally on a developer Mac, with the test report and a screen recording attached.
- Hosted **Windows** runners (2× minutes) run only through `workflow_dispatch`, triggered by hand, one batched job per checkpoint. Budget so far: **one run**, in the Gate (G-S01 together with the Windows part of G-S03). Any further Windows run needs explicit approval.
- Before a Windows run is triggered, the workflow is validated with actionlint and everything that can run on Linux or macOS has already passed, so the one run counts.
- "Local evidence" is acceptable proof only for OSes without affordable CI, and is labelled as such in the issue.
- **Minutes are billed per job, rounded up to a whole minute.**
  - A ten-second job costs a full minute, so small jobs run only when their own files change; for example, Python runs in its own `python` workflow.
  - Slow external steps run only when needed; for example, web-fixtures calls apt only when `ldd` reports a missing Chromium library.
  - Measured on 2026-12-02 and 2026-12-03: about 300 billed minutes a day, before PH1-T38.
:::

- **Linux** (ubuntu-latest, every PR): unit, contract suites, TCK, web fixtures, docs check; Xvfb + AT-SPI desktop fixtures from Phase 1.
- **macOS** (developer's Mac, local runs): Phase 0 desktop target; agent-desktop fixtures and the Phase 0 exit test.
- **Windows** (hosted, manual only): one batched run in the Gate; Windows desktop provider in Phase 1 and the Java Swing fixture in Phase 2 are verified in budgeted batched runs, each uploading screenshots and logs as artifacts.

## Docs Portal & Hosting Decision (`PH0-T20`)

The documentation portal runs on **VitePress** (MIT) with Markdown pages, generated sidebar navigation (`docs/.vitepress/config.mts`), Mermaid diagrams, and built-in local search.

- **CI verification:** `.github/workflows/docs.yml` runs `node scripts/check-docs.mjs` and `pnpm docs:build` on `ubuntu-latest` (`timeout-minutes: 5`, cancel-in-progress concurrency, path-filtered to `docs/**`, `scripts/check-docs.mjs`, and workflow/lockfile changes). VitePress fails the build on any dead internal link.
- **Hosting decision:** On our lowest GitHub plan, **GitHub Pages requires a public repository**. While the repository is private during Phase 0, developers preview the portal locally with `pnpm docs:dev` and CI proves every PR builds cleanly. Once the repository is made public ahead of the Phase 1 public alpha (`PH1-T21`), GitHub Pages deployment from `docs/.vitepress/dist` will be enabled at zero cost.
