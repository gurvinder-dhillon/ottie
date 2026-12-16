# AGENTS.md

Instructions for AI coding agents (and humans) working in this repository. Read this before changing anything.

## What Ottie is

Open source (Apache-2.0), code-first, AI-native RPA. Coding agents write automations as plain TypeScript or Python; a deterministic, durable runtime runs them across web, desktop and APIs; AI is used only to author, to heal a broken step, or for steps that genuinely need judgement. Status: **pre-alpha**. Phase 0 (walking skeleton) is complete, proven by the exit suite in `examples/hybrid-web-desktop`; Phase 1 (developer alpha) is in progress.

The design lives in the VitePress docs site in `docs/` (Markdown; `pnpm docs:dev` serves it locally, `pnpm docs:build` builds it). The decisions that matter most:

- `docs/architecture/adr/`: ADR-001 (TypeScript core, Playwright model), ADR-003 (one plugin contract, in-process or stdio), ADR-004 (step execution contract), ADR-005 (lockfile format).
- `docs/architecture/threat-model.md`: every feature must respect it.
- `docs/sdlc/testing-and-proof.md`: the Definition of Done and the CI budget.
- `docs/sdlc/roadmap.md`: phases and task IDs, mirrored 1:1 by GitHub issues.

If code and docs disagree, stop and raise it; do not silently pick one.

## Non-negotiable rules

1. **Test and prove everything.** Every change ships with automated tests. Nothing is "done" without evidence linked in the issue or PR: a CI run, test output, a trace, a screenshot or a recording. A test is only trusted once you have seen it fail for the right reason. Never claim a result you did not observe.
2. **Work from a GitHub issue.** All work is tracked in GitHub issues (titles start with the roadmap ID, e.g. `PH0-T05: ...`). The issue's acceptance checks are the brief. Do not start untracked work; open an issue first.
3. **Respect the CI budget.** The repository is public, so standard runners are free, but these rules stand (they were set for the private repository's 2,000-minute month, and a maintainer changes them):
   - Pull requests run on `ubuntu-latest` only. Every job sets `timeout-minutes`, cancel-in-progress `concurrency` and `paths` filters. Workflows do not re-run on `main` after a merge (`workflow_dispatch` runs them by hand).
   - Push once per pull request where possible, after the full local suite has passed: every push re-runs every matching job, and minutes are billed per job, rounded up.
   - Open pull requests as **drafts**: drafts run no CI. Mark the PR ready for review once, when the local suite is green.
   - Pull requests run one job, `ci`, whose parts (TypeScript, docs, Python, browser) switch on from the changed files (`scripts/ci-changes.mjs`). A new check goes into that job, behind the right switch, not into a new workflow, unless it needs another machine or a tool the job lacks (as the Java and installer workflows do).
   - **Never** add hosted macOS jobs (10× minutes) or self-hosted runners. macOS desktop tests run **locally** on a developer Mac, with the test report and a screen recording attached as evidence.
   - Hosted Windows jobs (2× minutes) exist only as `workflow_dispatch`, are triggered by a maintainer, and need explicit approval for each run.
4. **Security.** Follow the threat model. No secrets in code, fixtures, logs, traces, lockfiles or test results. Only permissive dependencies (Apache-2.0, MIT, BSD, ISC) in core; copyleft only as optional out-of-process plugins.
5. **Reuse before you build, and respect licences.** Before writing new code, check the issue's **Reference / reuse** section and `docs/architecture/reference-libraries.md`. Each pointer has a level: _depend_, _adapt_ (permissive licences only, verified at the exact version; keep the copyright, add an SPDX header naming the source and a `THIRD_PARTY_NOTICES` entry, and record the source commit in the PR) or _study_ (copyleft or source-available such as AGPL, GPL, SSPL: ideas only, never copy code).
   **Wrap-before-build check.** A PR that adds code for a service ADR-006 marks _wrap_ (web, desktop, vision, documents, executor, secrets, llm, trace, mcp, recorder, triggers, queues) must name, in its **Reuse** section, the upstream project and version it wraps, or record why none fits. Writing our own version of something an upstream project already does well needs that reason in the PR, approved by a maintainer. Two drifts this rule would have caught: the authoring MCP server written without the official MCP SDK (#129), and web locators that never handed off to Playwright (#128). **Wraps stay thin** (ADR-006 §11): an adapter maps the upstream project onto our contract and nothing more, so it reads like a dependency and version upgrades stay cheap. If a wrapper grows complex, say so in the PR. Depend only on well-maintained upstreams (Playwright, Vercel's agent-desktop, Zod, the official MCP SDK, Node built-ins); smaller projects such as PlatynUI, pyjab, Terminator and cua-driver are references we study or adapt code from, never runtime dependencies.
6. **Keep the core small.** Any new third-party runtime dependency in a core package (`packages/`) needs a recorded reason in its PR; a framework-level dependency needs an ADR. Prefer platform features (`node:sqlite`, `AsyncDisposableStack`) and thin adapters over frameworks (ADR-006).
   Every publishable package carries publish metadata (README, description, repository, `files`, `engines`); `pnpm check:packages` enforces it. Examples and templates are `private`.
7. **Desktop automation safety.** Automation that drives real apps on a developer machine may only act on apps it launched itself (for agent-desktop: `launch --no-attach`), must close them in a `finally` block, and must never write raw snapshots or screenshots of other apps to disk.

## Repository layout

```
packages/   TypeScript packages: protocol (public contracts), core (kernel, hosts, service registry), sdk-ts, journal,
            locators, lockfile, trace, cli, mcp, playwright-test, provider-tck,
            create-ottie (`npm create` templates for packs and plugins; placeholder `__name__`)
plugins/    First-party plugins on the public contracts: drivers, secrets, model providers, OpenTelemetry export, activity packs
python/     Python packages: ottie (the Python SDK) and ottie-plugin (stdio plugin helper, standard library only)
fixtures/   The web fixture (with UI mutations for healing tests), the macOS, Linux (GTK) and Windows (WinForms) fixture apps
            and the Swing fixture (java-swing)
examples/   Tested examples. greetings-pack and notes-driver are generated from the create-ottie templates: edit
            the template, never the example (`pnpm check:templates`). The others (exit suites, orchestrators,
            python-plugin) are written by hand.
skills/     Agent skills (agentskills.io) for Ottie users' coding agents: `npx skills add gurvinder-dhillon/ottie`
docs/       VitePress documentation site (Markdown; sidebar in docs/.vitepress/config.mts)
scripts/    Repository tooling: check-docs, check-packages, e2e-create, and roadmap/ (issues and roadmap generator)
spikes/     Time-boxed, reproducible experiments for gate spikes; not product code (see below)
.github/    Issue and PR templates, workflows
```

The intended layout (including `plugins/` and `fixtures/`) is in ADR-002. Extensions follow ADR-006: services, activities and drivers are all plugins built on the public contracts in `@ottie-ai/protocol`; the core never needs a change to add one.

## Spikes (`spikes/`)

A spike answers one question from a `G-Sxx` issue with runnable evidence. Spikes are held to the same engineering standards as product code, but they are not product code:

- One folder per spike, self-contained: its own private `package.json` with **exact** pinned versions and a committed lockfile. Not part of any workspace; never imported by product code.
- A `README.md` with: the question, how to run it, the results, and the decision.
- Small, reviewable evidence in `results/` (JSON). No raw snapshots, screenshots of other apps, personal paths or secrets.
- Code is formatted with Prettier and cleans up after itself (temp files, launched apps, child processes).
- **Lifecycle:** a spike is deleted in the PR that lands the production code replacing it (for example, the G-S02 journal spike was deleted when PH0-T05 landed, and its crash test became the journal package's contract suite). Its findings live on in the ADR and the issue.

## Commands

```bash
pnpm install && pnpm build && pnpm test            # TypeScript packages and examples
pnpm lint && pnpm typecheck                         # ESLint (no non-null assertions) and tsc (CI's build covers typecheck)
node scripts/ci-changes.mjs                         # which CI parts this branch's changes switch on (#220)
pnpm check:templates                                # examples/ still match the create-ottie templates
pnpm check:packages --pack                          # publish metadata and npm pack contents (after build)
pnpm test:e2e-create                                # a generated pack and driver install from tarballs and pass
node scripts/e2e-quickstart.mjs                     # the Quickstart, exactly as docs/getting-started/quickstart.md shows it (needs Chromium)
uv run python python/ottie/scripts/generate_api_reference.py   # regenerate docs/reference/python.md (--check in tests)
node --test scripts/user-docs.test.mjs               # guide examples, CLI/config/env references, llms.txt (after build)
pnpm docs:api && pnpm check:api                      # regenerate / check the SDK API reference (after build)
node packages/cli/dist/bin.js doctor                 # check this machine: Node, drivers, Chromium, macOS permissions, Python SDK
pnpm --filter @ottie-ai/sdk test:browser          # SDK end to end in Chromium (needs the Playwright browser)
OTTIE_MACOS_PHYSICAL=1 pnpm --filter @ottie-ai/provider-agent-desktop test:macos  # also the coordinate TCK checks (moves the real cursor)
pnpm --filter @ottie-ai/sdk test:macos            # SDK library mode and desktop traces against the macOS fixture app (on a Mac)
OTTIE_DESKTOP_INTEGRATION=1 pnpm --filter @ottie-ai/provider-agent-desktop test:desktop  # Linux/Windows fixture + TCK (CI: desktop-provider.yml)
pnpm new pack my-pack                               # new example from a template (or driver-plugin)
uv sync --all-packages && uv run pytest             # Python tests (--all-packages installs python/*); the Python SDK's
                                                    # kernel tests (python/ottie/tests/test_kernel.py) need pnpm build
uv run python python/ottie/scripts/generate_protocol.py  # regenerate the Python SDK's protocol models (--check in tests)
uv run ruff check python scripts                    # Python lint
node scripts/supply-chain.mjs --out .supply-chain --tools <dir>  # SBOMs, scan, checksums (PH1-T23; --install-tools <dir> first)
node --test scripts/install/install.test.mjs         # the one-line installer (PH1-T43); OTTIE_INSTALL_E2E_DIR=<tgz dir> for a real install
node scripts/release.mjs version <v> | publish-npm <dir> --dry-run | trust-npm  # release steps (PH1-T21; docs/sdlc/releasing.md)
node scripts/agent-rehearsal.mjs --packages <dir>    # a fresh agent sets up, writes and fixes a flow from the skills (local, #222)
node scripts/clean-local.mjs [--yes]               # list (or remove) test leftovers on this machine (#198)
node plugins/provider-java/scripts/build-agent.mjs && node fixtures/java-swing/build.mjs  # Java agent and Swing fixture (CI only: needs a JDK; PH2-T10)
xvfb-run -a node plugins/provider-java/scripts/test-agent.mjs --java <java>  # the agent's end-to-end tests (CI, .github/workflows/java-provider.yml)
OTTIE_JAVA_HOME=<jdk> xvfb-run -a pnpm --filter @ottie-ai/provider-java test:tck-java  # the Java driver's TCK on the real agent (CI; PH2-T11)
python3 scripts/roadmap/gen_roadmap.py              # regenerate the roadmap from the issue spec
node scripts/check-docs.mjs                         # docs: links, nav, manifest, IDs, no time estimates
npx prettier@3.10.1 --check .                       # formatting
pnpm --filter hybrid-web-desktop build && pnpm --filter hybrid-web-desktop test:exit  # Phase 0 exit suite (macOS part runs on a Mac)
pnpm --filter phase1-exit build && pnpm --filter phase1-exit test:exit  # Phase 1 exit scoreboard (OTTIE_EXIT_STRICT=1 proves it)
pnpm --filter @ottie-ai/journal test:contract   # ADR-004 contract suite, strict (also part of pnpm test)
node packages/journal/contract/crash-test.mjs <run.mjs> <label> --allow-conservative-pause  # executor plugins (ADR-004 §9)
```

## Docs

- The docs are a VitePress site in Markdown. Add a new page to the sidebar in `docs/.vitepress/config.mts` and to `docs/sdlc/manifest.json`; reuse the badges and containers of an existing page. Package READMEs, the root README, AGENTS.md and CONTRIBUTING.md are docs too: update them in the same PR as the code they describe, and `node scripts/check-docs.mjs` checks their links.
- **No time or effort estimates** anywhere in the roadmap (the docs check enforces it).
- ADRs are append-only: amend or supersede, never rewrite a decision's history. Agents do not mark ADRs Accepted; a maintainer does, after reviewing evidence.
- Run `node scripts/check-docs.mjs` before committing docs changes.

## Working alongside other agents

Several agents (and people) may work on this repository at the same time, on one machine.

- **One git worktree per agent and task,** under `.claude/worktrees/<agent>-<task>`. That folder is git-ignored and ignored by ESLint. The main checkout stays on `main`, for merging and review only. Never switch branches or edit files in another agent's worktree, or in the main checkout.
- **Set a worktree up** with `git worktree add -b <branch> .claude/worktrees/<agent>-<task> origin/main`, then `pnpm install --offline && pnpm build`.
  - pnpm links packages from one store per machine, so this takes seconds and downloads nothing.
  - Playwright browsers and the uv cache are shared too.
- **When a PR is merged,** remove the worktree first (`git worktree remove <path>`), then delete the branch. `gh pr merge --delete-branch`, run while the branch is checked out in a worktree, can remove that worktree under you.
- **macOS desktop tests take turns.** There is one desktop session and one fixture app, so every macOS test takes the machine-wide lock in `fixtures/macos-app/lock.mjs` before launching the app, and a second run waits. A new macOS test must do the same.
- **Unit, browser and CLI tests can run side by side:** they use temp folders and free ports.
  - Two full `pnpm test` runs at once compete for CPU. Use `pnpm test --concurrency=4` while another agent is active.
  - Treat a failure that only appears under load as a flake to re-run, never as proof. The PR's CI run is the verdict.

## Leave the machine clean

Tests and tools run on a developer's own Mac, so they write nothing outside the repository except:

- temp folders, removed by the test that made them, also when it fails;
- the shared caches the repository needs: the pnpm store, the uv cache, Playwright's browsers;
- the fixture app's single LaunchServices registration (`fixtures/macos-app/build.mjs` keeps one, #196);
- the desktop lock in `~/.ottie` while a macOS test runs. macOS tests run agent-desktop with a throwaway `AGENT_DESKTOP_HOME`, so nothing lands in `~/.agent-desktop` (#198);
- downloaded tools, such as Syft and Grype, and Grype's database, in the folder you give them.

After removing a worktree, or when a run was killed, run `node scripts/clean-local.mjs` to see what is left, then `node scripts/clean-local.mjs --yes` to remove it. A new test or tool that writes anywhere else needs a reason in its PR.

## Git and pull requests

- Branch from `main`, one branch per issue: `<type>/<issue-id>-<slug>`, e.g. `spike/g-s02-journal`, `feat/ph0-t05-step-journal`, `docs/...`, `chore/...`.
- Conventional Commits: `feat`, `fix`, `docs`, `test`, `chore`, `refactor`, `spike`, with the roadmap ID as scope where it helps (`spike(G-S02): ...`). Reference the issue (`Refs #4`, or `Closes #4` in the PR).
- Small, focused commits; no generated files, `node_modules`, build output, local settings (`.claude/`) or OS files.
- PRs use the template and must fill in the **Proof** section. Never merge your own PR; a maintainer merges.
- Close an issue only when its acceptance checks are met and the evidence is linked.
