---
title: "Phased Roadmap & Tasks"
---

<Badge type="info" text="Tier 3 · SDLC Delivery Plan" /> <Badge type="warning" text="No Time Estimates · Dependency & Exit-Test Driven" /> <Badge type="info" text="Tracked in GitHub Issues · one milestone per phase" />

# Phased Roadmap & High-Level Tasks

Ottie is built as a series of thin, working slices. Each phase ends with an **automated exit test** in CI (see [Testing & Proof](testing-and-proof.md)). Every task ID maps one-to-one to a GitHub issue, which holds the acceptance checks, the proof plan and the evidence.

```mermaid
flowchart LR
  G["Gate\nSpikes & Decisions"] --> P0["Phase 0\nWalking Skeleton"]
  P0 --> P1["Phase 1\nDeveloper Alpha"]
  P1 --> P2["Phase 2\nHealing PRs & Legacy Reach"]
  P2 --> P3["Phase 3\nControl Plane & Unattended Ops"]
  P3 --> P4["Phase 4\nEcosystem & Scale"]
```

*Each phase ships something usable and proves it with a CI exit test before the next begins.*

::: warning CI budget: macOS first, Windows rarely
The project runs on the lowest GitHub plan. Pull requests use only the cheap `ubuntu-latest` runner. Hosted macOS runners (10× minutes) are not used: macOS desktop tests run locally on the maintainer's Mac, with the test report and a screen recording attached (no self-hosted runners). Hosted Windows runners (2× minutes) run only when triggered by hand: **one** batched run in the Gate, and later only at budgeted checkpoints. That is why Phase 0's desktop target is macOS and Windows desktop arrives in Phase 1. See [Testing & Proof](testing-and-proof.md).
:::

## Gate — Spikes &amp; Decisions (before Phase 0 code)

**Goal:** Remove the risks that would force a rewrite: unverified dependencies, packaging, CI limits, and the contracts that are expensive to change later. The CI budget is tight (lowest GitHub plan): exactly **one** hosted Windows run is allowed in the Gate, and no hosted macOS runs (they cost 10× minutes); macOS work runs on the maintainer's Mac.

| ID | Task | Linked | Issue | Status |
| --- | --- | --- | --- | --- |
| `G-S01` | **Spike: agent-desktop on macOS (local) and Windows (one batched CI run).** Confirm `vercel-labs/agent-desktop` can be the default desktop driver. macOS is the Phase 0 desktop target and is explored locally on the maintainer's Mac. Windows gets exactly **one** hosted CI run (budget), batched with the Windows part of G-S03, so it must be fully prepared before it is triggered. | CAP-07, ADR-001 | [#60](https://github.com/gurvinder-dhillon/ottie/issues/60) | <Badge type="tip" text="Done" /> |
| `G-S02` | **Spike: step journal — Pi Durable vs in-house SQLite journal.** Choose how to implement the Phase 0 subset of ADR-004 (journaled steps, resume, `check` probes). | CAP-16, ADR-004 | [#4](https://github.com/gurvinder-dhillon/ottie/issues/4) | <Badge type="tip" text="Done" /> |
| `G-S03` | **Spike: Python SDK delivery — bundled kernel vs download-on-install.** Choose how `pip install ottie` gets the TypeScript kernel with no separate Node install. Compare two options: **(A)** a single-executable kernel bundled inside per-platform wheels, and **(B)** a small wheel that downloads a pinned, checksum-verified kernel binary on first `ottie install`. Note: Playwright for Python actually does both: it bundles its Node driver in platform wheels (A) and downloads browsers on `playwright install` (B). PyPI's default per-file limit is 100 MB, and a Node or Bun single executable is tens of MB per OS, so size matters. | CAP-01, ADR-001 | [#61](https://github.com/gurvinder-dhillon/ottie/issues/61) | <Badge type="tip" text="Done" /> |
| `G-S04` | **Spike: macOS accessibility setup and test path (decided: local runs).** Decide how macOS desktop tests run. Hosted macOS runners cost 10× minutes and are not used. Decision by the maintainer (2026-12-01): no self-hosted runner either; macOS desktop tests run **locally** on a developer Mac, with the test report and a screen recording attached as evidence. | CAP-07 | [#62](https://github.com/gurvinder-dhillon/ottie/issues/62) | <Badge type="tip" text="Done" /> |
| `G-D01` | **Accept ADR-003, ADR-004, ADR-005 and Threat Model v0.** Turn the drafted contracts into accepted decisions, backed by spike evidence. | ADR-003, ADR-004, ADR-005 | [#63](https://github.com/gurvinder-dhillon/ottie/issues/63) | <Badge type="tip" text="Done" /> |
| `G-S05` | **Service registry: decided — own minimal registry (Pi path), no Cordis.** Decide how ADR-006's open service registry is implemented. Decided by the maintainer without prototypes (2026-12-02): take the Pi path, a minimal core with low maintenance and maximum flexibility. Neither Cordis as a dependency nor a vendored copy: DeepSeek Harness vendors 12 Cordis-related packages with a log of over 25 local changes re-applied on every sync, and Cordis v4 has shipped only as release candidates. | ADR-006, ADR-003 | [#88](https://github.com/gurvinder-dhillon/ottie/issues/88) | <Badge type="tip" text="Done" /> |
| `G-S06` | **Spike: Vercel Workflow SDK as the default executor.** Decide whether a Workflow SDK World (Apache-2.0) becomes the default `executor` instead of our own journal. G-S02 compared only Pi Durable with an in-house journal. | ADR-006, ADR-004, CAP-16 | [#89](https://github.com/gurvinder-dhillon/ottie/issues/89) | <Badge type="tip" text="Done" /> |
| `G-D02` | **Accept ADR-006 (every RPA component is a replaceable service).** Turn ADR-006 from Proposed into an accepted decision. G-S05 (Pi path, no Cordis) and G-S06 (in-house journal as default executor) are done; what remains is proof that the minimal registry works and one contract decision. | ADR-006 | [#90](https://github.com/gurvinder-dhillon/ottie/issues/90) | <Badge type="tip" text="Done" /> |

::: info Gate exit
All spikes have findings and runnable evidence linked in their issues; ADR-003, ADR-004 and ADR-005 are Accepted (done), and ADR-006 is Accepted after G-S05 and G-S06.
:::

## Phase 0 — Walking Skeleton (web + macOS desktop, durable, agent-authored)

**Goal:** The thinnest version of the whole product that works end to end: a coding agent authors a flow across a browser and a macOS app, it runs deterministically, survives a crash, and a third-party Python plugin plugs in.

| ID | Task | Linked | Issue | Status |
| --- | --- | --- | --- | --- |
| `PH0-T01` | **Monorepo, CI and repository basics.** Set up the repository so every later task starts from a tested, CI-checked base. | ADR-002 | [#3](https://github.com/gurvinder-dhillon/ottie/issues/3) | <Badge type="tip" text="Done" /> |
| `PH0-T02` | **Protocol package (@ottie-ai/protocol).** Define the versioned contracts every plugin, SDK and host depends on. | CAP-09, ADR-003 | [#17](https://github.com/gurvinder-dhillon/ottie/issues/17) | <Badge type="tip" text="Done" /> |
| `PH0-T03` | **Provider TCK v0.** A conformance suite that any driver plugin, first-party or community, must pass. | CAP-09 | [#64](https://github.com/gurvinder-dhillon/ottie/issues/64) | <Badge type="tip" text="Done" /> |
| `PH0-T04` | **Kernel and plugin host (in-process + stdio).** The small kernel that loads plugins, routes targets and guarantees cleanup. | CAP-02, ADR-003 | [#65](https://github.com/gurvinder-dhillon/ottie/issues/65) | <Badge type="tip" text="Done" /> |
| `PH0-T05` | **Step journal (SQLite).** Implement the Phase 0 subset of the step execution contract.<br />*Reuse:* `spikes/journal` (G-S02 (Apache-2.0, adapt), earendil-works/pi (MIT, study) | CAP-16, ADR-004 | [#6](https://github.com/gurvinder-dhillon/ottie/issues/6) | <Badge type="tip" text="Done" /> |
| `PH0-T06` | **Locator engine v0 (chained locators, auto-wait).** Playwright-style locators over any driver's `UiNode` tree.<br />*Reuse:* mediar-ai/terminator (MIT, adapt), imbus/robotframework-PlatynUI (Apache-2.0, study), microsoft/playwright (Apache-2.0, study) | CAP-03 | [#66](https://github.com/gurvinder-dhillon/ottie/issues/66) | <Badge type="tip" text="Done" /> |
| `PH0-T07` | **Playwright provider.** The default web and Electron driver plugin.<br />*Reuse:* microsoft/playwright (Apache-2.0, depend) | CAP-06 | [#9](https://github.com/gurvinder-dhillon/ottie/issues/9) | <Badge type="tip" text="Done" /> |
| `PH0-T08` | **agent-desktop provider (macOS).** The default desktop driver plugin, macOS first, wrapping `vercel-labs/agent-desktop`.<br />*Reuse:* vercel-labs/agent-desktop (Apache-2.0, depend), trycua/cua (MIT, study) | CAP-07, ADR-001 | [#18](https://github.com/gurvinder-dhillon/ottie/issues/18) | <Badge type="tip" text="Done" /> |
| `PH0-T09` | **Selector lockfile v0.** Record fingerprints on the first run and resolve targets from them; no healing yet.<br />*Reuse:* browserbase/stagehand (MIT, study), web-infra-dev/midscene (MIT, study) | CAP-11, ADR-005 | [#26](https://github.com/gurvinder-dhillon/ottie/issues/26) | <Badge type="tip" text="Done" /> |
| `PH0-T10` | **Secret references and masking.** Secrets never reach a model, log, trace or lockfile. | CAP-20 | [#10](https://github.com/gurvinder-dhillon/ottie/issues/10) | <Badge type="tip" text="Done" /> |
| `PH0-T11` | **Structured run events.** Agent-legible run, step and action events, the basis for traces and for proving "zero model calls". | CAP-21 | [#11](https://github.com/gurvinder-dhillon/ottie/issues/11) | <Badge type="tip" text="Done" /> |
| `PH0-T12` | **CLI: init, run, runs, dev.** The command line for local development. | CAP-01 | [#12](https://github.com/gurvinder-dhillon/ottie/issues/12) | <Badge type="tip" text="Done" /> |
| `PH0-T13` | **Compact UI snapshot format with short refs.** A compact, model-friendly view of web and desktop trees.<br />*Reuse:* microsoft/playwright-mcp (Apache-2.0, adapt), vercel-labs/agent-desktop (Apache-2.0, study), trycua/cua (MIT, study), nottelabs/notte (SSPL-1.0, study) | CAP-05 | [#8](https://github.com/gurvinder-dhillon/ottie/issues/8) | <Badge type="tip" text="Done" /> |
| `PH0-T14` | **Authoring MCP server: snapshot, try_step, run.** Let coding agents explore apps and author flows.<br />*Reuse:* microsoft/playwright-mcp (Apache-2.0, adapt) | CAP-05 | [#14](https://github.com/gurvinder-dhillon/ottie/issues/14) | <Badge type="tip" text="Done" /> |
| `PH0-T15` | **Desktop targets in the authoring MCP server.** The same MCP tools work on macOS desktop apps.<br />*Reuse:* vercel-labs/agent-desktop (Apache-2.0, depend) | CAP-05, CAP-07 | [#19](https://github.com/gurvinder-dhillon/ottie/issues/19) | <Badge type="tip" text="Done" /> |
| `PH0-T16` | **TypeScript SDK surface: workflow() and ctx.step().** The public TypeScript API for writing flows. | CAP-01, ADR-004 | [#5](https://github.com/gurvinder-dhillon/ottie/issues/5) | <Badge type="tip" text="Done" /> |
| `PH0-T17` | **Reference Python stdio plugin.** Prove Python plugins work from day one. | CAP-09, ADR-003 | [#67](https://github.com/gurvinder-dhillon/ottie/issues/67) | <Badge type="tip" text="Done" /> |
| `PH0-T19` | **Repository hygiene and package metadata.** Make the repository look and work like a mature open-source project before more code lands: every package is ready to publish, starting a pack takes one command, and nothing in the root is stale. | ADR-002, ADR-006 | [#95](https://github.com/gurvinder-dhillon/ottie/issues/95) | <Badge type="tip" text="Done" /> |
| `PH0-T20` | **Docs portal on VitePress.** Move the hand-written HTML portal to VitePress (MIT): Markdown pages, generated navigation and built-in search, so contributors edit docs like code. The content and the ADR history stay the same. | — | [#96](https://github.com/gurvinder-dhillon/ottie/issues/96) | <Badge type="tip" text="Done" /> |
| `PH0-T22` | **Journal for many processes: busy timeout and run lease.** Let several processes on one machine share a journal, and make sure only one worker ever owns a run. A local experiment showed that 4 processes on one journal file all crash with `database is locked` (no busy timeout), and that two processes resuming the same run are kept apart only by luck. The lease is also the base for remote dispatch in PH3-T01. | CAP-16, ADR-004 | [#111](https://github.com/gurvinder-dhillon/ottie/issues/111) | <Badge type="tip" text="Done" /> |
| `PH0-T23` | **Run identity on every run and event.** Give every run and event the identity that reports, RBAC, audit and dashboards filter on, before stored data makes it a migration (ADR-007 §2.4). | CAP-16, CAP-21, ADR-007 | [#114](https://github.com/gurvinder-dhillon/ottie/issues/114) | <Badge type="tip" text="Done" /> |
| `PH0-T24` | **CLI loads plugins from project configuration.** `ottie run` and `ottie dev` load only the journal and environment secrets, so a flow that uses `ctx.web` or `ctx.desktop` cannot run from the CLI. Found while writing the Phase 0 exit suite (PH0-T18). | CAP-01, ADR-003, ADR-006 | [#119](https://github.com/gurvinder-dhillon/ottie/issues/119) | <Badge type="tip" text="Done" /> |
| `PH0-T18` | **Phase 0 exit test suite.** The automated test whose green run proves Phase 0 is done. Committed early; it fails until the phase is complete. | — | [#15](https://github.com/gurvinder-dhillon/ottie/issues/15) | <Badge type="tip" text="Done" /> |

::: tip Phase 0 exit test (automated)
1. A hybrid flow (web fixture → macOS fixture app) runs green on macOS in a local run on the maintainer's Mac, with the test report and a screen recording attached. Everything that does not need a desktop runs green in Linux CI.
1. The second run records **zero model calls** in its event log.
1. Killing the process mid-run and restarting resumes from the last completed step; the fixture's side-effect counter proves no step ran twice.
1. The reference Python plugin and the in-process mock pass the same TCK.
1. No artifact contains an injected secret value.
Plus an agent eval: Claude Code authors the hybrid flow through MCP from a one-paragraph prompt; transcript, generated code and trace attached to the milestone.
:::

## Phase 1 — Developer Alpha (public on npm and PyPI)

**Goal:** Something developers can adopt: both SDKs, Windows and Linux desktop added to macOS, first healing, traces, API steps and tests for flows.

| ID | Task | Linked | Issue | Status |
| --- | --- | --- | --- | --- |
| `PH1-T01` | **Python SDK (generated client, kernel from npm).** First-class Python SDK built the Playwright way.<br />*Reuse:* microsoft/playwright-python (Apache-2.0, study) | CAP-01 | [#49](https://github.com/gurvinder-dhillon/ottie/issues/49) | <Badge type="tip" text="Done" /> |
| `PH1-T03` | **Healing rung 1: alternate fingerprint strategies.** Recover moved or renamed elements without any model call.<br />*Reuse:* browserbase/stagehand (MIT, study), web-infra-dev/midscene (MIT, study), browser-use/browser-use (MIT, study), browser-use/workflow-use (AGPL-3.0, study) | CAP-12, ADR-005 | [#28](https://github.com/gurvinder-dhillon/ottie/issues/28) | <Badge type="tip" text="Done" /> |
| `PH1-T04` | **Healing rung 2: structural diff against the last good snapshot.** Recover from layout changes by diffing trees.<br />*Reuse:* browserbase/stagehand (MIT, study), web-infra-dev/midscene (MIT, study), browser-use/browser-use (MIT, study), browser-use/workflow-use (AGPL-3.0, study) | CAP-12, ADR-005 | [#29](https://github.com/gurvinder-dhillon/ottie/issues/29) | <Badge type="tip" text="Done" /> |
| `PH1-T05` | **Desktop on Windows (agent-desktop, UIA).** Windows desktop automation, the main target of enterprise RPA.<br />*Reuse:* vercel-labs/agent-desktop (Apache-2.0, depend), mediar-ai/terminator (MIT, adapt) | CAP-07 | [#50](https://github.com/gurvinder-dhillon/ottie/issues/50) | <Badge type="info" text="Planned" /> |
| `PH1-T06` | **Desktop on Linux (agent-desktop, AT-SPI).** Linux desktop automation.<br />*Reuse:* vercel-labs/agent-desktop (Apache-2.0, depend), imbus/robotframework-PlatynUI (Apache-2.0, study) | CAP-07 | [#52](https://github.com/gurvinder-dhillon/ottie/issues/52) | <Badge type="info" text="Planned" /> |
| `PH1-T07` | **Screenshot provider with coordinate fallback.** Capture and coordinate actions for UIs with no accessibility tree.<br />*Reuse:* trycua/cua (MIT, study) | CAP-08 | [#68](https://github.com/gurvinder-dhillon/ottie/issues/68) | <Badge type="tip" text="Done" /> |
| `PH1-T08` | **Local encrypted vault and OS keychain.** A built-in secret store plugin. | CAP-20 | [#33](https://github.com/gurvinder-dhillon/ottie/issues/33) | <Badge type="tip" text="Done" /> |
| `PH1-T09` | **Trace bundle and OpenTelemetry export.** A portable record of every run.<br />*Reuse:* microsoft/playwright (Apache-2.0, study) | CAP-21 | [#31](https://github.com/gurvinder-dhillon/ottie/issues/31) | <Badge type="tip" text="Done" /> |
| `PH1-T10` | **Trace viewer v1.** Inspect failed and healed runs.<br />*Reuse:* microsoft/playwright (Apache-2.0, study) | CAP-21 | [#32](https://github.com/gurvinder-dhillon/ottie/issues/32) | <Badge type="tip" text="Done" /> |
| `PH1-T11` | **`ottie fix &lt;run-id&gt;` v1.** Let a coding agent repair a failed run. | CAP-21 | [#35](https://github.com/gurvinder-dhillon/ottie/issues/35) | <Badge type="tip" text="Done" /> |
| `PH1-T12` | **API steps from OpenAPI specs.** APIs before UIs: typed API steps. | CAP-25 | [#21](https://github.com/gurvinder-dhillon/ottie/issues/21) | <Badge type="tip" text="Done" /> |
| `PH1-T13` | **Excel helpers.** Read and write spreadsheets in flows. | CAP-26 | [#22](https://github.com/gurvinder-dhillon/ottie/issues/22) | <Badge type="tip" text="Done" /> |
| `PH1-T14` | **Documents service, LiteParse adapter and document activity pack.** A `documents` service (ADR-006) with LiteParse as the first provider, so flows and our own activities (`ai.extract`, PDF and Office helpers) never depend on one parser.<br />*Reuse:* run-llama/liteparse (Apache-2.0, depend), docling-project/docling (MIT, depend), Unstructured-IO/unstructured (Apache-2.0, depend) | CAP-26, ADR-006 | [#23](https://github.com/gurvinder-dhillon/ottie/issues/23) | <Badge type="tip" text="Done" /> |
| `PH1-T15` | **Email helpers: IMAP/SMTP and Microsoft Graph.** Send and read email in flows. | CAP-26 | [#24](https://github.com/gurvinder-dhillon/ottie/issues/24) | <Badge type="tip" text="Done" /> |
| `PH1-T16` | **`ottie test`: run flows against recorded snapshots.** Flows are tested like code. | CAP-27 | [#34](https://github.com/gurvinder-dhillon/ottie/issues/34) | <Badge type="tip" text="Done" /> |
| `PH1-T17` | **AI step primitives and model provider layer.** Explicit, typed AI steps. | CAP-28 | [#25](https://github.com/gurvinder-dhillon/ottie/issues/25) | <Badge type="tip" text="Done" /> |
| `PH1-T18` | **Plugin hooks and single-file plugins.** Guards and extensions in one file.<br />*Reuse:* earendil-works/pi (MIT, adapt) | CAP-10, ADR-003 | [#69](https://github.com/gurvinder-dhillon/ottie/issues/69) | <Badge type="tip" text="Done" /> |
| `PH1-T19` | **Ten reference automations with tests.** Realistic examples that prove the product. | — | [#36](https://github.com/gurvinder-dhillon/ottie/issues/36) | <Badge type="tip" text="Done" /> |
| `PH1-T20` | **Quickstart and concepts docs.** Users can start without help. | — | [#16](https://github.com/gurvinder-dhillon/ottie/issues/16) | <Badge type="tip" text="Done" /> |
| `PH1-T21` | **Public alpha release (npm and PyPI).** Ship the alpha. | — | [#37](https://github.com/gurvinder-dhillon/ottie/issues/37) | <Badge type="info" text="Planned" /> |
| `PH1-T22` | **Phase 1 exit test suite.** The automated test whose green run proves Phase 1 is done. | — | [#70](https://github.com/gurvinder-dhillon/ottie/issues/70) | <Badge type="info" text="Planned" /> |
| `PH1-T23` | **Release supply chain: SBOM, signing, provenance, scanner readiness.** Enterprise users and their scanners inspect what we publish. Re-scoped on 2026-12-03: we no longer bundle Node (ADR-001 amendment), so there is no embedded runtime for us to patch; users run their own Node. | CAP-01, Threat Model T4 | [#77](https://github.com/gurvinder-dhillon/ottie/issues/77) | <Badge type="info" text="Planned" /> |
| `PH1-T43` | **Install: `ottie doctor`, an install guide, and a one-line install script.** Python users need Node and the Ottie CLI (ADR-001 amendment of 2026-12-03). Installing should be one command for most people, a documented manual path for everyone else, and an offline path for locked-down machines; and anyone should be able to check a machine and see exactly what to fix. | CAP-01, ADR-001 | [#174](https://github.com/gurvinder-dhillon/ottie/issues/174) | <Badge type="info" text="Planned" /> |
| `PH1-T45` | **Coding agents: MCP setup for each agent, and installable agent skills.** Ottie is written by coding agents, so connecting one must be copy-paste and the agent must know how to write a correct flow. Many projects now ship Agent Skills (agentskills.io) installable with `npx skills add`; Ottie should too, and they must work in agents without MCP (pi) through the CLI. | CAP-01, ADR-006 | [#204](https://github.com/gurvinder-dhillon/ottie/issues/204) | <Badge type="tip" text="Done" /> |
| `PH1-T46` | **User docs: guides, references and llms.txt.** After the Quickstart and concepts, a user needs task guides and complete references, and their coding agent needs the docs as plain text. | CAP-01 | [#206](https://github.com/gurvinder-dhillon/ottie/issues/206) | <Badge type="tip" text="Done" /> |
| `PH1-T24` | **Run queries, reports and metrics.** Let teams pull reports and build dashboards with their own tools: run queries on the executor contract, exports, and metrics through the `trace` service (ADR-007 §2.3). No analytics engine of our own. | CAP-21, ADR-007 | [#115](https://github.com/gurvinder-dhillon/ottie/issues/115) | <Badge type="tip" text="Done" /> |
| `PH1-T25` | **Environment profiles.** One flow runs on a laptop with `.env` secrets and in production with a vault, without code changes: environments are profiles in the project configuration (ADR-007 §2.5). | CAP-20, ADR-006, ADR-007 | [#116](https://github.com/gurvinder-dhillon/ottie/issues/116) | <Badge type="tip" text="Done" /> |
| `PH1-T26` | **Choose and apply the project name.** The names `taskwright` (npm and PyPI) and the `@taskwright` npm scope belong to other projects, one of them an AI-agent orchestration product, so we cannot publish under them. Choose a name we can own, then rename everything in one pass before the public alpha. Moved from Phase 0 (it was PH0-T21) once the Phase 0 exit suite was green: the rename does not block the walking skeleton, but it must land before PH1-T21 (public alpha). | — | [#97](https://github.com/gurvinder-dhillon/ottie/issues/97) | <Badge type="tip" text="Done" /> |
| `PH1-T27` | **Wait for an element's state or text.** The Phase 0 agent eval had to write its own polling loop (`waitForText`) to wait for a confirmation. Add `locator.waitFor({ state, hasText, timeoutMs })` as a thin extension of the existing auto-wait loop; on web it delegates to Playwright's own `locator.waitFor`. Decision: no assertion library of our own (flows use `postCondition` and `waitFor`; tests use Vitest's `expect`). | CAP-03, ADR-006 | [#125](https://github.com/gurvinder-dhillon/ottie/issues/125) | <Badge type="tip" text="Done" /> |
| `PH1-T28` | **Desktop selectors by accessibility identifier.** In the Phase 0 agent eval the desktop snapshot showed no `id` for the fixture's labels, although the app sets accessibility identifiers and our adapter maps `identifier` to `automationId`; the agent fell back to `role=text &gt;&gt; nth(3)`. Make `id=` work on desktop the way `data-testid` does on the web, by wrapping what agent-desktop offers (or reporting it upstream), not by building our own accessibility layer. | CAP-07, ADR-006 | [#126](https://github.com/gurvinder-dhillon/ottie/issues/126) | <Badge type="tip" text="Done" /> |
| `PH1-T29` | **Plugin factory contract for configured plugins.** The CLI's plugin loader special-cases our own packages by export name (`createPlaywrightProvider`, `createAgentDesktopProvider`) and treats any plugin whose name contains `secrets` as a secrets plugin, so a community driver cannot receive the secret resolver. Define one factory contract every plugin package can implement. | ADR-003, ADR-006 | [#127](https://github.com/gurvinder-dhillon/ottie/issues/127) | <Badge type="tip" text="Done" /> |
| `PH1-T30` | **Web locators push down to Playwright.** ADR-006 decided that locators push down to Playwright's own locators on the web, but the web driver reports `nativeQueryPushdown: false` and every web action goes through our snapshot matching. Reuse Playwright's mature locator engine, auto-wait and actionability checks for web targets; keep our snapshot engine for desktop and other drivers. | CAP-03, CAP-06, ADR-006 | [#128](https://github.com/gurvinder-dhillon/ottie/issues/128) | <Badge type="tip" text="Done" /> |
| `PH1-T31` | **Authoring MCP server on the official MCP TypeScript SDK.** ADR-006 decided to wrap the official MCP TypeScript SDK for our MCP servers, but the authoring server implements the protocol by hand (`initialize`, `tools/list`, JSON-RPC framing). Move it onto the SDK so protocol upgrades, transports and capabilities come from upstream instead of our own code. | CAP-05, ADR-006 | [#129](https://github.com/gurvinder-dhillon/ottie/issues/129) | <Badge type="tip" text="Done" /> |
| `PH1-T32` | **Chaos test: a plugin process outlived its run once under load.** During the full local suite for PH1-T30 (31 packages testing in parallel, with browsers), the PH0-T04 chaos test failed once: a tracked process (`[36445]`) was still alive 3 s after its run was killed. It passed 11 of 11 times afterwards, isolated and under browser load. A flaky chaos test could hide a real orphan race, so find out which it is. | CAP-09, ADR-003 | [#132](https://github.com/gurvinder-dhillon/ottie/issues/132) | <Badge type="tip" text="Done" /> |
| `PH1-T33` | **Playwright interop: existing Playwright code and tests run with Ottie.** Every Playwright user should be able to adopt Ottie with almost no effort. Today the SDK does not expose the Playwright `Page`, so existing Playwright code cannot run inside a durable step, and there is no Playwright Test fixture although the usage docs promise one. | CAP-01, CAP-06 | [#134](https://github.com/gurvinder-dhillon/ottie/issues/134) | <Badge type="tip" text="Done" /> |
| `PH1-T34` | **Desktop capability matrix and build plan.** ADR-006 §11: we depend on agent-desktop (maintained by Vercel) and build what it lacks ourselves; PlatynUI, pyjab, Terminator and cua-driver are references only. Make the gap explicit so each missing capability has an owner. | CAP-07, ADR-006 | [#135](https://github.com/gurvinder-dhillon/ottie/issues/135) | <Badge type="tip" text="Done" /> |
| `PH1-T35` | **Library mode: drive an app from one function, without the runtime.** Someone who only wants to type into and read from a desktop or web app inside their own code (a UiPath workflow, a script, a LangGraph node) should not need a kernel, a journal or a config. Today the SDK requires an executor, and using the drivers directly is low-level and undocumented. | CAP-01, CAP-07 | [#137](https://github.com/gurvinder-dhillon/ottie/issues/137) | <Badge type="tip" text="Done" /> |
| `PH1-T36` | **Use Ottie from your orchestrator: guides and tiny adapters.** People build complex workflows in Temporal, Airflow, LangGraph, Google ADK, the Vercel Workflow SDK or UiPath. Ottie should drop into each as a library inside their nodes, with no adapter to maintain beyond a thin one where it helps. Replacing our executor with Temporal or a Workflow SDK World stays PH4-T01. | CAP-22, ADR-006, ADR-007 | [#138](https://github.com/gurvinder-dhillon/ottie/issues/138) | <Badge type="tip" text="Done" /> |
| `PH1-T37` | **Child runs: one flow calls another durably (`ctx.callFlow`).** A flow cannot start another flow and depend on its result durably. Calling the other flow's code inline loses its own run, history and identity; chaining through the CLI or an outside orchestrator loses resume. ADR-007 already says fan-out is expressed as child runs; this brings the single-machine part forward from PH3-T01. Queues stay PH3-T03, remote dispatch stays PH3-T01. | CAP-16, ADR-004, ADR-007 | [#146](https://github.com/gurvinder-dhillon/ottie/issues/146) | <Badge type="tip" text="Done" /> |
| `PH1-T38` | **Keep CI within the lowest plan's minutes.** On 2026-12-02 and 2026-12-03, CI used about 300 billed minutes a day, which uses up a 2,000-minute month in about a week. Two causes need no loss of coverage: the web-fixtures job's apt step (normally 12 s, with a tail of 3 to 9 minutes on slow mirrors, once hitting the job timeout), and the Python job (about 10 s, billed as a full minute) running on every TypeScript change. | AGENTS.md rule 3 | [#154](https://github.com/gurvinder-dhillon/ottie/issues/154) | <Badge type="tip" text="Done" /> |
| `PH1-T39` | **Authoring MCP server: repair tools for failed runs.** A coding agent working through the authoring MCP server (`snapshot`, `try_step`, `run`) cannot use `ottie fix` (PH1-T11) without shelling out to the CLI. The server should offer the same repair loop as tools, within its existing default-deny allow-list. | CAP-21, ADR-005 | [#158](https://github.com/gurvinder-dhillon/ottie/issues/158) | <Badge type="tip" text="Done" /> |
| `PH1-T40` | **Desktop native query and wait pushdown (agent-desktop find / wait).** `agent-desktop@1.4.0` already exposes native `find` (`--native-id`, `--role`, `--name`, `--value`, `--text`, `--state`, `--root`) and `wait` (`--element`, `--wait-for`, `--wait-for-gone`). Wire them into `@ottie-ai/provider-agent-desktop` (`DriverProvider.query` and `waitFor`) so desktop locators avoid full snapshots on every poll.<br />*Reuse:* vercel-labs/agent-desktop (Apache-2.0, depend), mediar-ai/terminator (MIT, adapt) | CAP-07, ADR-006 | [#160](https://github.com/gurvinder-dhillon/ottie/issues/160) | <Badge type="tip" text="Done" /> |
| `PH1-T41` | **Desktop secondary surfaces, scroll/context actions, and headless refusal handling.** `agent-desktop@1.4.0` is headless-first by default, requires `--surface &lt;name&gt;` for secondary surfaces (`sheet`, `popover`, `menu`, `menubar`, `alert`), and returns structured `POLICY_DENIED` refusals when an action needs `--headed`. Surface these cleanly in `@ottie-ai/provider-agent-desktop` without ever auto-escalating to `--headed`.<br />*Reuse:* vercel-labs/agent-desktop (Apache-2.0, depend), trycua/cua (MIT, study) | CAP-07, ADR-006 | [#161](https://github.com/gurvinder-dhillon/ottie/issues/161) | <Badge type="tip" text="Done" /> |
| `PH1-T42` | **One-call local runtime in the SDK (`createLocalRuntime`).** To run a flow from code today a developer imports `OttieKernel` from `@ottie-ai/core`, registers the journal, a secret store and the drivers by hand, then calls `createRuntime({ kernel })`. Found by the Phase 1 exit suite (PH1-T22): its clean-install smoke test needs a second package import before the first flow can run. The quickstart (PH1-T20) should need one import and one call. | CAP-01, ADR-006 | [#169](https://github.com/gurvinder-dhillon/ottie/issues/169) | <Badge type="tip" text="Done" /> |

::: tip Phase 1 exit test (automated)
All ten reference automations pass on their target OS in both TypeScript and Python (Linux in CI, macOS locally with attached evidence, Windows in one budgeted batched run); mutated fixture UIs are recovered by rungs 1–2 with post-conditions passing; packages install cleanly from npm and PyPI on all three OSes.
:::

## Phase 2 — Healing Pull Requests &amp; Legacy Reach

**Goal:** The full self-healing loop and the hard enterprise surfaces.

*Epics: split into task issues when this phase starts.*

| ID | Task | Linked | Issue | Status |
| --- | --- | --- | --- | --- |
| `PH2-T01` | **Healing rung 3: small-model element match.** Recover elements a deterministic rung cannot, using a small model on the accessibility tree.<br />*Reuse:* browserbase/stagehand (MIT, study), web-infra-dev/midscene (MIT, study), browser-use/browser-use (MIT, study), browser-use/workflow-use (AGPL-3.0, study) | CAP-12 | [#30](https://github.com/gurvinder-dhillon/ottie/issues/30) | <Badge type="info" text="Planned" /> |
| `PH2-T02` | **Healing rungs 4–6 and healing pull requests.** Local vision grounding, budgeted frontier model on redacted screenshots, then a person; accepted heals open reviewed pull requests.<br />*Reuse:* browserbase/stagehand (MIT, study), web-infra-dev/midscene (MIT, study), browser-use/browser-use (MIT, study), browser-use/workflow-use (AGPL-3.0, study) | CAP-08, CAP-12 | [#47](https://github.com/gurvinder-dhillon/ottie/issues/47) | <Badge type="info" text="Planned" /> |
| `PH2-T03` | **PII redaction, per-flow model policy and Threat Model v1.** Nothing sensitive leaves the machine without policy; threat model covers prompt injection and heal permissions. | CAP-24 | [#44](https://github.com/gurvinder-dhillon/ottie/issues/44) | <Badge type="info" text="Planned" /> |
| `PH2-T04` | **Recorder to code.** Record human web and desktop actions into idiomatic TypeScript or Python plus lockfile.<br />*Reuse:* mediar-ai/terminator (MIT, adapt) | CAP-13 | [#46](https://github.com/gurvinder-dhillon/ottie/issues/46) | <Badge type="info" text="Planned" /> |
| `G-S07` | **Spike: a Java agent inside the app as the Swing/AWT driver.** Decide whether PH2-T05 drives Java Swing/AWT apps with a small Java agent loaded into the app's own JVM (`-javaagent`, or `JAVA_TOOL_OPTIONS` for native launchers) instead of a Windows-only Java Access Bridge sidecar. The agent reads the Swing tree and acts on Swing's event thread, so it needs no real input, works on every OS and is testable on ubuntu CI. It only reaches apps Ottie launches, which AGENTS.md section 7 already requires. Runs on Linux CI only: nothing Java runs on the maintainer's Mac.<br />*Reuse:* jalian-systems/marathonv5 (Apache-2.0, adapt), assertj/assertj-swing (Apache-2.0, adapt), google/access-bridge-explorer (Apache-2.0, study) | ADR-006, CAP-14 | [#210](https://github.com/gurvinder-dhillon/ottie/issues/210) | <Badge type="info" text="Planned" /> |
| `PH2-T05` | **Java Swing/AWT provider (Java agent inside the app).** Automate Java Swing/AWT apps on every OS through a Java agent Ottie loads into apps it launches (decided by G-S07), with locators, healing, the lockfile and traces unchanged. Java 8 or later. A Java Access Bridge sidecar for apps Ottie cannot launch is optional and later.<br />*Reuse:* jalian-systems/marathonv5 (Apache-2.0, adapt), assertj/assertj-swing (Apache-2.0, adapt), gaozhao1989/pyjab (MIT from v1.6.0, adapt) | CAP-14 | [#71](https://github.com/gurvinder-dhillon/ottie/issues/71) | <Badge type="info" text="Planned" /> |
| `PH2-T06` | **Network-to-API promotion.** Turn UI steps into direct typed HTTP calls using captured traffic. | CAP-15 | [#54](https://github.com/gurvinder-dhillon/ottie/issues/54) | <Badge type="info" text="Planned" /> |
| `PH2-T07` | **XPath structural queries.** Expressive structural queries for complex grids.<br />*Reuse:* imbus/robotframework-PlatynUI (Apache-2.0, adapt) | CAP-04 | [#72](https://github.com/gurvinder-dhillon/ottie/issues/72) | <Badge type="info" text="Planned" /> |
| `PH2-T08` | **Healing benchmark, canary runs and AI step evaluation.** Published heal success rate and continuous evaluation of AI steps. | CAP-12, CAP-28 | [#48](https://github.com/gurvinder-dhillon/ottie/issues/48) | <Badge type="info" text="Planned" /> |
| `PH2-T09` | **Phase 2 exit test suite.** The automated test whose green run proves Phase 2 is done. | — | [#73](https://github.com/gurvinder-dhillon/ottie/issues/73) | <Badge type="info" text="Planned" /> |

::: tip Phase 2 exit test (automated)
A mutated fixture UI is healed with the post-condition passing and a pull request is opened containing the lockfile diff and evidence; the Java Swing fixture passes the TCK in a budgeted Windows run; the healing benchmark result is published.
:::

## Phase 3 — Control Plane &amp; Unattended Operations

**Goal:** Teams run production automations unattended, with queues, people in the loop and audit.

*Epics: split into task issues when this phase starts.*

| ID | Task | Linked | Issue | Status |
| --- | --- | --- | --- | --- |
| `PH3-T01` | **Full journal: sleeps, signals, Postgres, remote dispatch.** Long-running flows across workers on Postgres.<br />*Reuse:* earendil-works/pi (MIT, study) | CAP-16, ADR-004 | [#7](https://github.com/gurvinder-dhillon/ottie/issues/7) | <Badge type="info" text="Planned" /> |
| `PH3-T02` | **Control plane service with scheduler and triggers.** A self-hostable service for schedules, webhooks and event triggers, implementing the `triggers` contract (ADR-006, ADR-007). | CAP-18 | [#38](https://github.com/gurvinder-dhillon/ottie/issues/38) | <Badge type="info" text="Planned" /> |
| `PH3-T03` | **Work queues with idempotency keys.** Transactional queues with priorities, retries and dead-letter replay. | CAP-17 | [#39](https://github.com/gurvinder-dhillon/ottie/issues/39) | <Badge type="info" text="Planned" /> |
| `PH3-T04` | **Human task inbox and live takeover.** People approve, correct and take over runs, then hand back. | CAP-19 | [#41](https://github.com/gurvinder-dhillon/ottie/issues/41) | <Badge type="info" text="Planned" /> |
| `PH3-T05` | **Session and identity vault, external vault plugins.** Managed sessions and CyberArk / HashiCorp / AWS plugins. | CAP-20 | [#43](https://github.com/gurvinder-dhillon/ottie/issues/43) | <Badge type="info" text="Planned" /> |
| `PH3-T06` | **RBAC, audit log and release approvals.** Who can run, change and approve what — recorded. | CAP-24 | [#42](https://github.com/gurvinder-dhillon/ottie/issues/42) | <Badge type="info" text="Planned" /> |
| `PH3-T07` | **Machine pool and unattended Windows workers.** Workers that run unattended: locked screens, RDP, auto-logon, hardening guide. | CAP-07 | [#40](https://github.com/gurvinder-dhillon/ottie/issues/40) | <Badge type="info" text="Planned" /> |
| `PH3-T08` | **Run-time MCP server exposing flows as tools.** Other agents can call published flows as tools. | CAP-05 | [#45](https://github.com/gurvinder-dhillon/ottie/issues/45) | <Badge type="info" text="Planned" /> |
| `PH3-T10` | **Workers contract and capacity-aware dispatch.** A `workers` service says where runs execute and what each place can do (web slots, desktop sessions, OS, apps, labels), so runs are dispatched to capacity and users bring their own machines and clouds (ADR-007 §2.2, §2.3). | CAP-07, ADR-007 | [#117](https://github.com/gurvinder-dhillon/ottie/issues/117) | <Badge type="info" text="Planned" /> |
| `PH3-T09` | **Phase 3 exit test suite.** The automated test whose green run proves Phase 3 is done. | — | [#74](https://github.com/gurvinder-dhillon/ottie/issues/74) | <Badge type="info" text="Planned" /> |

::: tip Phase 3 exit test (automated)
With the Docker Compose control plane: a worker killed mid-run is resumed on another worker without repeating side effects; a 2FA screen pauses for live takeover and resumes; every action appears in the audit log.
:::

## Phase 4 — Ecosystem &amp; Scale

**Goal:** Ottie as an ecosystem: other orchestrators, document intelligence, more drivers, shared plugins and a hosted offering.

*Epics: split into task issues when this phase starts.*

| ID | Task | Linked | Issue | Status |
| --- | --- | --- | --- | --- |
| `PH4-T01` | **Temporal executor, Airflow operator and ADK guide.** Adopt Ottie inside existing orchestrators.<br />*Reuse:* temporalio/sdk-typescript (MIT, depend) | CAP-22 | [#51](https://github.com/gurvinder-dhillon/ottie/issues/51) | <Badge type="info" text="Planned" /> |
| `PH4-T02` | **Document AI and agent nodes on the durable log.** Schema-validated document extraction and agent steps in the same journal.<br />*Reuse:* docling-project/docling (MIT, depend), google/adk-python (Apache-2.0, study) | CAP-23 | [#75](https://github.com/gurvinder-dhillon/ottie/issues/75) | <Badge type="info" text="Planned" /> |
| `PH4-T03` | **SAP GUI, Citrix and terminal drivers.** First-party or community drivers for the hardest enterprise surfaces. | CAP-09 | [#53](https://github.com/gurvinder-dhillon/ottie/issues/53) | <Badge type="info" text="Planned" /> |
| `PH4-T04` | **Sandbox fleets: log in once, fork many workers.** Snapshot-forkable browser and desktop sandboxes.<br />*Reuse:* steel-dev/steel-browser (Apache-2.0, depend), trycua/cua (MIT, study) | CAP-24 | [#55](https://github.com/gurvinder-dhillon/ottie/issues/55) | <Badge type="info" text="Planned" /> |
| `PH4-T05` | **Plugin and domain pack registry.** A curated catalog with TCK badges. | CAP-24 | [#56](https://github.com/gurvinder-dhillon/ottie/issues/56) | <Badge type="info" text="Planned" /> |
| `PH4-T06` | **Generated low-code view of flows.** A visual view generated from code, never the source of truth. | — | [#57](https://github.com/gurvinder-dhillon/ottie/issues/57) | <Badge type="info" text="Planned" /> |
| `PH4-T07` | **Process mining and SOP or video to automation.** Draft flows from recorded work and documents. | — | [#58](https://github.com/gurvinder-dhillon/ottie/issues/58) | <Badge type="info" text="Planned" /> |
| `PH4-T08` | **Hosted cloud offering.** Managed control plane, sandboxes and analytics dashboards as the sustainability model (ADR-007). | — | [#59](https://github.com/gurvinder-dhillon/ottie/issues/59) | <Badge type="info" text="Planned" /> |
| `PH4-T09` | **Phase 4 exit test suite.** The automated test whose green run proves Phase 4 is done. | — | [#76](https://github.com/gurvinder-dhillon/ottie/issues/76) | <Badge type="info" text="Planned" /> |

::: tip Phase 4 exit test (automated)
The same workflow passes the identical ADR-004 contract suite on the built-in journal and on Temporal; a community plugin installed from the registry passes the TCK in CI.
:::

## Risks

| Risk | Mitigation |
| --- | --- |
| agent-desktop is young (first release 2026) and concentrated on one main maintainer | Spike G-S01 first; every driver sits behind the `DriverProvider` contract and the TCK, so it can be swapped (cua-driver, Terminator). |
| Tight CI budget and no Windows machine; Windows is the main RPA market | macOS first (free, local); Windows proven in rare, fully prepared, batched runs with uploaded artifacts. Options if budget changes: make the repo public (standard runners are free for public repos), or a cloud Windows VM. |
| Desktop reliability varies widely across legacy apps | Fixture apps in CI; screenshot fallback; "supported" only means covered by a test. |
| Healing becomes untrustworthy | Post-conditions required for any heal; production never rewrites lockfiles; heals go through reviewed pull requests; published benchmark. |
| Scope too broad for a small team | Strict phase exit tests; later-phase items stay as epics until their phase starts. |
| Licence contamination | Only permissive dependencies in core; copyleft tools only as optional out-of-process plugins. |
| Two-runtime friction for Python users | Kernel bundled in the wheel (spike G-S03); Python SDK ships in the first public release. |
