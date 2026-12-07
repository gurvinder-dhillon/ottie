# Single source for the GitHub issue reconciliation and the roadmap task tables.
# Each entry: key, existing issue number (or None = create), title, links, labels(areas), deps, and body parts.
# Phase 0/1 and Gate items are tasks/spikes; Phase 2-4 items are epics.

MILESTONES = {
    "gate": {
        "title": "Gate: Spikes & Decisions",
        "number": None,
        "description": "Reopened for ADR-006 (G-S05, G-S06, G-D02). Remove rewrite risks before the code that depends on them: verify agent-desktop (macOS locally, Windows in one batched CI run), the step journal, Python wheel delivery and a free macOS CI path; accept ADR-003/004/005. Exit: spike findings linked and ADRs Accepted. See docs/sdlc/roadmap.html.",
    },
    "0": {
        "title": "Phase 0: Walking skeleton",
        "number": 1,
        "description": "Thinnest end-to-end product: agent-authored hybrid web + macOS desktop flow, deterministic, crash-resumable, with a third-party Python plugin. Exit: automated Phase 0 exit test green in CI. See docs/sdlc/roadmap.html.",
    },
    "1": {
        "title": "Phase 1: Developer alpha",
        "number": 2,
        "description": "Public alpha on npm and PyPI: both SDKs, Windows and Linux desktop added, first healing rungs, traces, API steps, flow tests. Exit: Phase 1 exit test green. See docs/sdlc/roadmap.html.",
    },
    "2": {
        "title": "Phase 2: Healing PRs & legacy reach",
        "number": 3,
        "description": "Full self-healing loop ending in reviewed pull requests, Java Swing, recorder, network-to-API, XPath. Exit: Phase 2 exit test green. See docs/sdlc/roadmap.html.",
    },
    "3": {
        "title": "Phase 3: Control plane & unattended ops",
        "number": 4,
        "description": "Queues, triggers, human tasks with live takeover, vault, RBAC and audit, unattended Windows workers. Exit: Phase 3 exit test green. See docs/sdlc/roadmap.html.",
    },
    "4": {
        "title": "Phase 4: Ecosystem & scale",
        "number": None,
        "description": "Temporal and Airflow, document AI and agent nodes, SAP/Citrix/terminal drivers, sandbox fleets, plugin registry, hosted offering. Exit: Phase 4 exit test green. See docs/sdlc/roadmap.html.",
    },
}

NEW_LABELS = {
    "phase: gate": ("5319e7", "Spikes and decisions before Phase 0 code"),
    "phase: 4": ("c5def5", "Phase 4: ecosystem and scale"),
    "type: spike": ("fbca04", "Time-boxed investigation ending in findings and a decision"),
    "area: plugins": ("0e8a16", "Plugin contract, plugin host and Provider TCK"),
}

PHASE_GOALS = {
    "gate": "Remove the risks that would force a rewrite: unverified dependencies, packaging, CI limits, and the contracts that are expensive to change later. The CI budget is tight (lowest GitHub plan): exactly <strong>one</strong> hosted Windows run is allowed in the Gate, and no hosted macOS runs (they cost 10× minutes); macOS work runs on the maintainer's Mac.",
    "0": "The thinnest version of the whole product that works end to end: a coding agent authors a flow across a browser and a macOS app, it runs deterministically, survives a crash, and a third-party Python plugin plugs in.",
    "1": "Something developers can adopt: both SDKs, Windows and Linux desktop added to macOS, first healing, traces, API steps and tests for flows.",
    "2": "The full self-healing loop and the hard enterprise surfaces.",
    "3": "Teams run production automations unattended, with queues, people in the loop and audit.",
    "4": "Ottie as an ecosystem: other orchestrators, document intelligence, more drivers, shared plugins and a hosted offering.",
}

PHASE_TITLES = {
    "gate": "Gate — Spikes &amp; Decisions (before Phase 0 code)",
    "0": "Phase 0 — Walking Skeleton (web + macOS desktop, durable, agent-authored)",
    "1": "Phase 1 — Developer Alpha (public on npm and PyPI)",
    "2": "Phase 2 — Healing Pull Requests &amp; Legacy Reach",
    "3": "Phase 3 — Control Plane &amp; Unattended Operations",
    "4": "Phase 4 — Ecosystem &amp; Scale",
}

EXIT_TESTS = {
    "gate": "All spikes have findings and runnable evidence linked in their issues; ADR-003, ADR-004 and ADR-005 are Accepted (done), and ADR-006 is Accepted after G-S05 and G-S06.",
    "0": "<ol><li>A hybrid flow (web fixture → macOS fixture app) runs green on macOS in a local run on the maintainer's Mac, with the test report and a screen recording attached. Everything that does not need a desktop runs green in Linux CI.</li><li>The second run records <strong>zero model calls</strong> in its event log.</li><li>Killing the process mid-run and restarting resumes from the last completed step; the fixture's side-effect counter proves no step ran twice.</li><li>The reference Python plugin and the in-process mock pass the same TCK.</li><li>No artifact contains an injected secret value.</li></ol>Plus an agent eval: Claude Code authors the hybrid flow through MCP from a one-paragraph prompt; transcript, generated code and trace attached to the milestone.",
    "1": "All ten reference automations pass on their target OS in both TypeScript and Python (Linux in CI, macOS locally with attached evidence, Windows in one budgeted batched run); mutated fixture UIs are recovered by rungs 1–2 with post-conditions passing; packages install cleanly from npm and PyPI on all three OSes.",
    "2": "A mutated fixture UI is healed with the post-condition passing and a pull request is opened containing the lockfile diff and evidence; the Java Swing fixture passes the TCK in a budgeted Windows run; the healing benchmark result is published.",
    "3": "With the Docker Compose control plane: a worker killed mid-run is resumed on another worker without repeating side effects; a 2FA screen pauses for live takeover and resumes; every action appears in the audit log.",
    "4": "The same workflow passes the identical ADR-004 contract suite on the built-in journal and on Temporal; a community plugin installed from the registry passes the TCK in CI.",
}

I = []  # issues


def add(key, num, phase, title, links, areas, goal, checks, proof, deps=(), kind=None, comment=None):
    I.append(
        dict(
            key=key,
            num=num,
            phase=phase,
            title=title,
            links=links,
            areas=areas,
            goal=goal,
            checks=checks,
            proof=proof,
            deps=list(deps),
            kind=kind,
            comment=comment,
        )
    )


# ---------------- Gate ----------------
add(
    "G-S01",
    None,
    "gate",
    "Spike: agent-desktop on macOS (local) and Windows (one batched CI run)",
    "CAP-07 · ADR-001",
    ["desktop"],
    "Confirm `vercel-labs/agent-desktop` can be the default desktop driver. macOS is the Phase 0 desktop target and is explored locally on the maintainer's Mac. Windows gets exactly **one** hosted CI run (budget), batched with the Windows part of G-S03, so it must be fully prepared before it is triggered.",
    [
        "macOS (local): spike code in `spikes/agent-desktop/` drives TextEdit and a tiny fixture app from Node: list windows, snapshot the tree, fill a field, click a button, read the result.",
        "macOS: the accessibility permissions a developer must grant are documented (feeds G-S04).",
        "Binding approach chosen and documented (CLI vs native binding from Node), with measured latency per snapshot and per action.",
        "Background behaviour recorded: does it work when the window is not focused?",
        "Project health recorded: release cadence, maintainer concentration, API changes across the last releases.",
        "Windows (one run): a `workflow_dispatch`-only job, validated with actionlint and dry-run on Linux first, drives a WinForms fixture and Notepad, uploads screenshots and logs, and also runs the G-S03 Windows wheel check. Triggered once, by the maintainer.",
    ],
    "Local macOS run: test output plus a short screen recording attached here. Windows: link the single workflow run and its artifacts. Post findings; amend ADR-001 if needed.",
    kind="spike",
    comment="Updated for the CI budget: macOS is now the Phase 0 desktop target (explored locally); Windows gets one batched hosted run shared with G-S03.",
)
add(
    "G-S02",
    4,
    "gate",
    "Spike: step journal — Pi Durable vs in-house SQLite journal",
    "CAP-16 · ADR-004",
    ["runtime"],
    "Choose how to implement the Phase 0 subset of ADR-004 (journaled steps, resume, `check` probes).",
    [
        "Two prototypes in `spikes/journal/`: one on Pi Durable (`packages/durable`), one minimal in-house SQLite journal.",
        "Both pass the same crash test: SIGKILL at every step boundary and mid-step; completed steps never re-run.",
        "Compared on: dependency weight, API fit with `ctx.step`, journaling results of steps that run in a Python process, path to Postgres and Temporal.",
        "Decision recorded and ADR-004 updated.",
    ],
    "Link the CI run of the shared crash test against both prototypes and post the comparison table here.",
    kind="spike",
    comment="Re-scoped from the old executor ADR to a spike comparing Pi Durable with an in-house journal, per the new docs (ADR-004).",
)
add(
    "G-S03",
    None,
    "gate",
    "Spike: Python SDK delivery — bundled kernel vs download-on-install",
    "CAP-01 · ADR-001",
    ["infra", "sdk"],
    "Choose how `pip install ottie` gets the TypeScript kernel with no separate Node install. Compare two options: **(A)** a single-executable kernel bundled inside per-platform wheels, and **(B)** a small wheel that downloads a pinned, checksum-verified kernel binary on first `ottie install`. Note: Playwright for Python actually does both: it bundles its Node driver in platform wheels (A) and downloads browsers on `playwright install` (B). PyPI's default per-file limit is 100 MB, and a Node or Bun single executable is tens of MB per OS, so size matters.",
    [
        "Build the kernel as a single executable (compare Node SEA and Bun compile) for macos-arm64, linux-x64 and windows-x64; record raw and compressed sizes against PyPI's 100 MB default limit.",
        "Option A: platform wheels built and installed into a clean virtualenv; a Python hello flow calls the kernel over stdio.",
        "Option B: a small wheel plus `ottie install` that downloads the pinned binary, verifies its SHA-256, caches it per version, and fails safely when offline; document the air-gapped install path.",
        "macOS (local Mac): for both options, test whether the binary runs unsigned, needs ad-hoc signing, or needs Developer ID signing and notarization; check the quarantine attribute and Gatekeeper behaviour for binaries delivered by pip vs downloaded at install.",
        "Windows: both options checked inside the single batched G-S01 Windows run (SmartScreen / Defender behaviour noted).",
        "Recommendation recorded, covering size, signing cost, offline installs, supply-chain risk (Threat Model T4) and start-up time.",
    ],
    "Linux results from CI (cheap ubuntu runner), macOS results from a local run with output attached, Windows results from the single G-S01 run. Post the comparison table here.",
    kind="spike",
    comment="Expanded: compare a bundled kernel with Playwright-style download-on-install, including wheel size against PyPI's 100 MB limit and macOS signing/Gatekeeper friction.",
)
add(
    "G-S04",
    None,
    "gate",
    "Spike: macOS accessibility setup and test path (decided: local runs)",
    "CAP-07",
    ["testing", "desktop"],
    "Decide how macOS desktop tests run. Hosted macOS runners cost 10× minutes and are not used. Decision by the maintainer (2026-12-01): no self-hosted runner either; macOS desktop tests run **locally** on a developer Mac, with the test report and a screen recording attached as evidence.",
    [
        "Accessibility (TCC) permissions needed by the process that runs the tests are documented (done in G-S01: Accessibility for the launching app only; Screen Recording not needed).",
        "Decision recorded: macOS desktop tests run locally with attached evidence; no hosted or self-hosted macOS runners.",
        "Docs updated: Testing & Proof, the roadmap and AGENTS.md state the local-run rule.",
    ],
    "Link the docs commit that records the decision.",
    kind="spike",
    comment="Decided by the maintainer: no self-hosted runner. macOS desktop tests run locally, with the test report and a screen recording attached as evidence.",
)
add(
    "G-D01",
    None,
    "gate",
    "Accept ADR-003, ADR-004, ADR-005 and Threat Model v0",
    "ADR-003 · ADR-004 · ADR-005",
    ["docs"],
    "Turn the drafted contracts into accepted decisions, backed by spike evidence.",
    [
        "Each ADR links the spike evidence that supports it and is moved from Proposed to Accepted (or amended).",
        "Open questions raised by the spikes are resolved in the ADR text.",
        "`node scripts/check-docs.mjs` passes.",
    ],
    "Link the merged docs PR.",
    deps=["G-S01", "G-S02", "G-S03", "G-S04"],
)

add(
    "G-S05",
    None,
    "gate",
    "Service registry: decided — own minimal registry (Pi path), no Cordis",
    "ADR-006 · ADR-003",
    ["plugins", "runtime"],
    "Decide how ADR-006's open service registry is implemented. Decided by the maintainer without prototypes (2026-12-02): take the Pi path, a minimal core with low maintenance and maximum flexibility. Neither Cordis as a dependency nor a vendored copy: DeepSeek Harness vendors 12 Cordis-related packages with a log of over 25 local changes re-applied on every sync, and Cordis v4 has shipped only as release candidates.",
    [
        "Decision recorded in ADR-006: the registry is a minimal extension of our kernel (PH0-T04), with named services, provide/replace, new service names and observe-or-wrap events.",
        "Rule recorded in ADR-006 and AGENTS.md: a new third-party runtime dependency in a core package needs a recorded reason; a framework-level dependency needs an ADR.",
        "Distribution recorded in ADR-006: one-file plugins, packages from npm, PyPI or Git, pinned; an agent skill writes plugins and packs.",
        "The proof that the registry works (new service, Python provider, chaos test) moves to G-D02.",
    ],
    "Link the merged docs PR that records the decision.",
    kind="spike",
    comment="Decided without a spike: the Pi path (own minimal registry), no Cordis. See ADR-006 section 8.",
)
add(
    "G-S06",
    None,
    "gate",
    "Spike: Vercel Workflow SDK as the default executor",
    "ADR-006 · ADR-004 · CAP-16",
    ["runtime"],
    "Decide whether a Workflow SDK World (Apache-2.0) becomes the default `executor` instead of our own journal. G-S02 compared only Pi Durable with an in-house journal.",
    [
        "The fixture workflow from `spikes/journal` runs on the Workflow SDK with `@workflow/world-local` in a plain Node process (no web framework), using the SDK's standalone build.",
        "It runs through the unchanged shared crash test (`spikes/journal/shared/crash-test.mjs`): SIGKILL at 4 points in each of 5 steps; target 21/21 including `check` probes and pause-instead-of-repeat for unprotected state-changing steps.",
        "The Postgres World is tried against the same test, or the reason it is not is recorded.",
        "Compared with the in-house journal: dependency weight, build-time transform requirements, journaling steps that run in a Python process, observability, and the path to Temporal.",
        "Decision recorded in ADR-006 and ADR-004.",
    ],
    "Link the CI run (Linux) of the crash test against the Workflow SDK and post the comparison table here.",
    kind="spike",
)
add(
    "G-D02",
    None,
    "gate",
    "Accept ADR-006 (every RPA component is a replaceable service)",
    "ADR-006",
    ["docs", "plugins"],
    "Turn ADR-006 from Proposed into an accepted decision. G-S05 (Pi path, no Cordis) and G-S06 (in-house journal as default executor) are done; what remains is proof that the minimal registry works and one contract decision.",
    [
        "Through the kernel's registry, using only public contracts: a community-style plugin defines a new service and another plugin consumes it, without core changes.",
        "A Python plugin provides an existing service over stdio through the registry, and the PH0-T04 chaos test still passes.",
        "One activity pack and one driver plugin are each built from a template using only public contracts, with tests passing.",
        'The ADR-004 "conservative pause" amendment (proposed by G-S06) is decided and the contract suite updated to match.',
        "ADR-003 is marked amended by ADR-006; the blocked Phase 0 tasks are updated to the accepted design; `node scripts/check-docs.mjs` passes.",
    ],
    "Link the merged PRs with the registry proof, the template-built pack and plugin, and the ADR updates.",
    deps=["G-S05", "G-S06"],
)

# ---------------- Phase 0 ----------------
add(
    "PH0-T01",
    3,
    "0",
    "Monorepo, CI and repository basics",
    "ADR-002",
    ["infra", "docs"],
    "Set up the repository so every later task starts from a tested, CI-checked base.",
    [
        "pnpm + Turborepo TypeScript workspace with strict TS, lint and format; uv Python workspace; Vitest and Pytest wired up.",
        "CI on every PR runs on `ubuntu-latest` only (lint, unit tests, docs check), with `timeout-minutes` and cancel-in-progress concurrency; macOS desktop tests run locally (no hosted or self-hosted macOS runners); hosted Windows jobs exist only as `workflow_dispatch`.",
        "A deliberately failing test fails CI (shown once in the PR).",
        "LICENSE (Apache-2.0), CONTRIBUTING (with the Definition of Done), CODE_OF_CONDUCT and SECURITY.md are present.",
    ],
    "Link the green CI run and the red run from the deliberate failure.",
    deps=["G-D01"],
    comment="Re-scoped from a Python package scaffold to the TypeScript + Python monorepo in ADR-002. Absorbs #2 (repository basics).",
)
add(
    "PH0-T02",
    17,
    "0",
    "Protocol package (@ottie-ai/protocol)",
    "CAP-09 · ADR-003",
    ["sdk", "plugins"],
    "Define the versioned contracts every plugin, SDK and host depends on.",
    [
        "Zod schemas for `UiNode`, `TargetDescriptor`, `ActionRequest`/`ActionResult`, `DriverProvider`, the `definePlugin` manifest and JSON-RPC messages.",
        "JSON Schema exported for Python code generation; every schema carries a version.",
        "Unit tests accept valid fixtures and reject invalid ones.",
    ],
    "Link the CI run and the generated JSON Schema artifact.",
    deps=["PH0-T01"],
    comment="Moved from Phase 1 to Phase 0 and re-scoped to the protocol package (ADR-003).",
)
add(
    "PH0-T03",
    None,
    "0",
    "Provider TCK v0",
    "CAP-09",
    ["testing", "plugins"],
    "A conformance suite that any driver plugin, first-party or community, must pass.",
    [
        "Covers node normalisation, stale-ref handling, timeouts and leak-free disposal.",
        "Runs against any provider through an adapter, in-process or via the stdio host.",
        "A mock provider passes in both hosts; a deliberately broken provider produces a readable failure report.",
    ],
    "Link the CI run showing the mock passing in both hosts and the broken one failing.",
    deps=["G-D02", "PH0-T02", "PH0-T04"],
)
add(
    "PH0-T04",
    None,
    "0",
    "Kernel and plugin host (in-process + stdio)",
    "CAP-02 · ADR-003",
    ["runtime", "plugins"],
    "The small kernel that loads plugins, routes targets and guarantees cleanup.",
    [
        "Loads in-process TypeScript plugins and stdio plugins from config, pinned by version and checksum.",
        "Disposal stacks per plugin, run and step, released last-in-first-out.",
        "Router picks the provider with the highest `canHandle` score.",
        "Chaos test: killing a run at random points leaves no child process alive (checked from the OS process table).",
    ],
    "Link the CI run including the chaos test (Linux CI; macOS locally with evidence attached).",
    deps=["PH0-T02"],
)
add(
    "PH0-T05",
    6,
    "0",
    "Step journal (SQLite)",
    "CAP-16 · ADR-004",
    ["runtime"],
    "Implement the Phase 0 subset of the step execution contract.",
    [
        "`ctx.step` journals results before the next step starts; resume returns journaled results without re-running.",
        "ADR-004 contract suite: SIGKILL at every step boundary and mid-step; completed steps never re-run; read-only steps retry.",
        "A state-changing step without `check` or `idempotencyKey` pauses instead of repeating; a `check` that reports done marks the step complete.",
        "Results of steps executed in a Python process can be journaled over RPC (stub client is enough here).",
    ],
    "Link the CI run of the contract suite (Linux CI; macOS locally with evidence attached).",
    deps=["G-S06", "G-D02", "PH0-T04", "G-S02"],
)
add(
    "PH0-T06",
    None,
    "0",
    "Locator engine v0 (chained locators, auto-wait)",
    "CAP-03",
    ["sdk"],
    "Playwright-style locators over any driver's `UiNode` tree.",
    [
        "Parses chained role, name and text locators and matches them against `UiNode` trees.",
        "Auto-wait with timeout, actionability checks (visible and enabled), and transparent stale-ref retry.",
        "Benchmark committed: matching on a 2,000-node tree (target under 2 ms), result recorded in the PR.",
    ],
    "Link the CI run and the benchmark output.",
    deps=["PH0-T02"],
)
add(
    "PH0-T07",
    9,
    "0",
    "Playwright provider",
    "CAP-06",
    ["web"],
    "The default web and Electron driver plugin.",
    [
        "Passes the Provider TCK.",
        "Integration tests against the local web fixture site: form fill, navigation, download.",
        "Secret fills go through the driver injection path and never appear in events or snapshots.",
    ],
    "Link the CI run and a trace or screenshot of the fixture flow.",
    deps=["G-D02", "PH0-T03", "PH0-T06"],
)
add(
    "PH0-T08",
    18,
    "0",
    "agent-desktop provider (macOS)",
    "CAP-07 · ADR-001",
    ["desktop"],
    "The default desktop driver plugin, macOS first, wrapping `vercel-labs/agent-desktop`.",
    [
        "Passes the Provider TCK on macOS against the macOS fixture app (run locally, with the test report and a screen recording attached).",
        "Fill, click and read work; background behaviour is documented.",
        "No leaked processes after a run (chaos test).",
    ],
    "Attach the local macOS test report and a screen recording.",
    deps=["G-D02", "PH0-T03", "PH0-T06", "G-S01"],
    comment="Re-scoped from Terminator to vercel-labs/agent-desktop behind the DriverProvider contract (ADR-001).",
)
add(
    "PH0-T09",
    26,
    "0",
    "Selector lockfile v0",
    "CAP-11 · ADR-005",
    ["healing"],
    "Record fingerprints on the first run and resolve targets from them; no healing yet.",
    [
        "Per-flow lockfile with stable `step / target` keys and deterministic serialisation.",
        "Round-trip test: recording twice produces byte-identical files.",
        "Refactor test: moving a step within the file produces no lockfile diff.",
        "Masking test: no crop or attribute contains an injected secret value.",
    ],
    "Link the CI run of the three tests.",
    deps=["PH0-T05", "PH0-T06"],
    comment="Moved from Phase 1 to Phase 0 as lockfile v0 (record and resolve only), per ADR-005.",
)
add(
    "PH0-T10",
    10,
    "0",
    "Secret references and masking",
    "CAP-20",
    ["security"],
    "Secrets never reach a model, log, trace or lockfile.",
    [
        "`ctx.secrets.ref(name)` is resolved by the driver at the moment of typing; environment-backed provider.",
        "Values are masked in logs, events, snapshots and error messages.",
        "An artifact scan test fails if any injected secret value appears anywhere.",
    ],
    "Link the CI run including the artifact scan.",
    deps=["G-D02", "PH0-T04"],
)
add(
    "PH0-T11",
    11,
    "0",
    "Structured run events",
    "CAP-21",
    ["runtime", "traces"],
    'Agent-legible run, step and action events, the basis for traces and for proving "zero model calls".',
    [
        "Events with timings, errors and a model-call counter, as compact JSON.",
        "Stored per run and queryable by run id.",
        "The exit test asserts `model_calls == 0` from these events.",
    ],
    "Link the CI run and an example event log.",
    deps=["PH0-T05"],
)
add(
    "PH0-T12",
    12,
    "0",
    "CLI: init, run, runs, dev",
    "CAP-01",
    ["cli"],
    "The command line for local development.",
    [
        "`ottie init` scaffolds a project whose example test passes.",
        "`run` executes a flow and prints its run id; `runs` lists runs with status.",
        "`dev` starts everything in one process with no external services.",
        "CLI end-to-end tests in Linux CI and on macOS.",
    ],
    "Link the CI run of the CLI tests.",
    deps=["PH0-T05", "PH0-T11"],
    comment="Absorbs #13 (`ottie dev`).",
)
add(
    "PH0-T13",
    8,
    "0",
    "Compact UI snapshot format with short refs",
    "CAP-05",
    ["mcp", "web"],
    "A compact, model-friendly view of web and desktop trees.",
    [
        "Web and desktop trees serialise to compact text with short refs that map back to nodes.",
        "Size budget recorded on fixture pages.",
        "Page text is labelled as untrusted data (Threat Model T3).",
    ],
    "Link the CI run and sample snapshots.",
    deps=["PH0-T02"],
)
add(
    "PH0-T14",
    14,
    "0",
    "Authoring MCP server: snapshot, try_step, run",
    "CAP-05",
    ["mcp"],
    "Let coding agents explore apps and author flows.",
    [
        "stdio MCP server exposing `snapshot`, `try_step` and `run`.",
        "Session target allow-list (Threat Model T2); `try_step` does not journal.",
        "Integration test drives the tools through an MCP client against the web fixture.",
    ],
    "Link the CI run of the MCP integration test.",
    deps=["PH0-T13", "PH0-T07", "PH0-T12"],
)
add(
    "PH0-T15",
    19,
    "0",
    "Desktop targets in the authoring MCP server",
    "CAP-05 · CAP-07",
    ["desktop", "mcp"],
    "The same MCP tools work on macOS desktop apps.",
    [
        "`snapshot` and `try_step` work against the macOS fixture, with skeleton and drill for large trees.",
        "Integration test on macOS, run locally with evidence attached.",
    ],
    "Link the macOS run.",
    deps=["PH0-T14", "PH0-T08"],
)
add(
    "PH0-T16",
    5,
    "0",
    "TypeScript SDK surface: workflow() and ctx.step()",
    "CAP-01 · ADR-004",
    ["sdk"],
    "The public TypeScript API for writing flows.",
    [
        "`workflow({ id, input, run })` with Zod-typed inputs.",
        "`ctx.step` with `check`, `idempotencyKey`, `postCondition` and `retry`; `ctx.web`, `ctx.desktop`, `ctx.secrets`.",
        "Type-level tests and a generated API reference.",
    ],
    "Link the CI run and the generated reference.",
    deps=["G-D02", "PH0-T05", "PH0-T06"],
    comment="Re-scoped from Python decorators to the TypeScript SDK surface (ADR-001, ADR-004).",
)
add(
    "PH0-T17",
    None,
    "0",
    "Reference Python stdio plugin",
    "CAP-09 · ADR-003",
    ["plugins", "examples"],
    "Prove Python plugins work from day one.",
    [
        "`python/ottie-plugin` helper for writing stdio plugins.",
        "An example driver for a fixture target passes the same TCK as the in-process mock.",
        "Packaged with uv; tested in Linux CI and on macOS.",
    ],
    "Link the CI run showing the Python plugin passing the TCK.",
    deps=["G-D02", "PH0-T03", "PH0-T04"],
)
add(
    "PH0-T19",
    None,
    "0",
    "Repository hygiene and package metadata",
    "ADR-002 · ADR-006",
    ["infra"],
    "Make the repository look and work like a mature open-source project before more code lands: every package is ready to publish, starting a pack takes one command, and nothing in the root is stale.",
    [
        "Every publishable package (npm and PyPI) has a README, `description`, `repository`, `files` (or the equivalent) and `engines`, and a CI check (`scripts/check-packages.mjs`) fails if any of them is missing.",
        "`templates/` and `scripts/new-from-template.mjs` move into a `create-*` package, so `npm create <name>@latest my-pack` works. The examples are still generated from it and drift-checked in CI.",
        "Workflows for closed spikes (`gate-windows.yml`, `spike-g-s03.yml`) are removed (their runs stay linked from the closed issues), and `ci.yml` gains `workflow_dispatch` so a maintainer can re-run CI on `main` after a GitHub outage.",
        "The issue and roadmap tooling (`issues_spec.py`, `apply_issues.py`, `gen_roadmap.py`) is moved into `scripts/roadmap/`, so anyone can regenerate the roadmap from the issues.",
        "The root README states the current phase, the repository layout and the developer commands, with a CI badge.",
    ],
    "Link the PR, a CI run with the new package check (and that check failing on a package with a field removed), and `npm create` producing a pack whose tests pass.",
    deps=["G-D02"],
)
add(
    "PH0-T20",
    None,
    "0",
    "Docs portal on VitePress",
    "—",
    ["docs"],
    "Move the hand-written HTML portal to VitePress (MIT): Markdown pages, generated navigation and built-in search, so contributors edit docs like code. The content and the ADR history stay the same.",
    [
        "Every page in `docs/` is converted to Markdown with its content unchanged (badges and callouts become VitePress components or containers); ADRs keep their full history.",
        "Navigation lives in `docs/.vitepress/config.mts`; `docs/assets/app.js` and the hand-written HTML are removed.",
        "`scripts/check-docs.mjs` is ported: dead links (VitePress fails the build on them), manifest, capability and ADR IDs, and no time estimates.",
        "`gen_roadmap.py` writes the roadmap as Markdown.",
        "CI builds the site on pull requests that touch docs (ubuntu, with paths filters and a timeout). Hosting is decided and recorded: GitHub Pages needs a public repository on our plan.",
    ],
    "Link the PR, a CI run of the docs build, and screenshots of the home page, an ADR and search.",
    deps=["PH0-T19"],
)
add(
    "PH0-T22",
    None,
    "0",
    "Journal for many processes: busy timeout and run lease",
    "CAP-16 · ADR-004",
    ["runtime"],
    "Let several processes on one machine share a journal, and make sure only one worker ever owns a run. A local experiment showed that 4 processes on one journal file all crash with `database is locked` (no busy timeout), and that two processes resuming the same run are kept apart only by luck. The lease is also the base for remote dispatch in PH3-T01.",
    [
        "The journal waits for SQLite locks instead of failing (busy timeout), including while the database file is first created.",
        "A run has a lease (owner, host, pid, expiry). Only the owner writes to the run; a second process gets a clear `RunLeasedError` instead of running steps.",
        "A crashed owner's lease is taken over at once on the same machine (its pid is dead) and after expiry from another machine; a live owner renews it while it runs.",
        "A worker that lost its lease stops before its next write (`LeaseLostError`), so a stolen run never has two writers.",
        "Tests: N processes run different runs on one journal; N processes race for the same run and exactly one runs each step; the ADR-004 contract suite still passes 21/21.",
    ],
    "Link the PR, the CI run of the multi-process tests and the contract suite, and the mutation results.",
    deps=["PH0-T05"],
)
add(
    "PH0-T23",
    None,
    "0",
    "Run identity on every run and event",
    "CAP-16 · CAP-21 · ADR-007",
    ["runtime", "sdk"],
    "Give every run and event the identity that reports, RBAC, audit and dashboards filter on, before stored data makes it a migration (ADR-007 §2.4).",
    [
        "Runs and events carry `project`, `environment`, `flow` (id and version), `trigger` (kind and id) and `worker` (id and host); run ids are unique across machines.",
        "The event schema in `@ottie-ai/protocol` and the journal schema are versioned, and older journals are upgraded in place.",
        "The SDK and CLI fill them in (`ottie run` sets the trigger to `cli`), and `ottie runs` can filter on project, environment and status.",
        "The fields never contain secret values (masking test).",
    ],
    "Link the PR and its CI run, with the schema-upgrade test.",
    deps=["PH0-T22", "PH0-T11", "PH0-T16"],
)
add(
    "PH0-T24",
    None,
    "0",
    "CLI loads plugins from project configuration",
    "CAP-01 · ADR-003 · ADR-006",
    ["sdk", "plugins"],
    "`ottie run` and `ottie dev` load only the journal and environment secrets, so a flow that uses `ctx.web` or `ctx.desktop` cannot run from the CLI. Found while writing the Phase 0 exit suite (PH0-T18).",
    [
        "`ottie.config.json` lists plugins (in-process packages or stdio entries with checksums, as ADR-003 defines), and the CLI loads them into the kernel for `run` and `dev`.",
        "`ottie init` scaffolds a config with the Playwright driver and environment secrets; the scaffolded project runs a web flow from the CLI.",
        "A plugin whose checksum does not match is refused with a clear error (Threat Model T4).",
        "The Phase 0 exit suite runs the hybrid flow through `ottie run` (its pending check passes).",
    ],
    "Link the PR, its CI run, and a local macOS run of the hybrid flow through the CLI.",
    deps=["PH0-T12", "PH0-T23"],
)
add(
    "PH0-T18",
    15,
    "0",
    "Phase 0 exit test suite",
    "—",
    ["testing", "examples"],
    "The automated test whose green run proves Phase 0 is done. Committed early; it fails until the phase is complete.",
    [
        "Hybrid flow (web fixture → macOS fixture app) runs green on macOS in a local run (test report and screen recording attached); everything else green in Linux CI.",
        "The second run records zero model calls in its event log.",
        "Kill mid-run and restart: resumes from the last completed step; side-effect counter proves no step ran twice.",
        "The reference Python plugin and the in-process mock pass the same TCK.",
        "No artifact contains an injected secret value.",
        "Agent eval: Claude Code authors the hybrid flow through MCP from a one-paragraph prompt; transcript, code and trace attached.",
    ],
    "Link the green exit-test CI run from the Phase 0 milestone.",
    deps=[
        "PH0-T07",
        "PH0-T08",
        "PH0-T09",
        "PH0-T10",
        "PH0-T11",
        "PH0-T12",
        "PH0-T15",
        "PH0-T16",
        "PH0-T17",
        "PH0-T23",
        "PH0-T24",
    ],
)

# ---------------- Phase 1 ----------------
P1 = [
    (
        "PH1-T01",
        49,
        "Python SDK (generated client, kernel from npm)",
        "CAP-01",
        ["sdk"],
        "First-class Python SDK built the Playwright way.",
        [
            "Client and Pydantic models generated from the protocol schemas; sync and async APIs.",
            "The SDK starts the kernel from the Ottie CLI installed from npm (or `OTTIE_KERNEL`), and when none is found it names the exact install commands (ADR-001 amendment of 2026-12-03, replacing G-S03's bundled wheels).",
            "Parity test runs the same flows through the TypeScript and Python SDKs (the Phase 1 exit suite's healing flow; the reference automations are added through PH1-T19 and the exit suite's E1).",
            "Library mode in Python (`ottie.web.open`, `ottie.desktop.launch`, `ottie.secrets.ref`), matching the TypeScript one (PH1-T35), with the UiPath guide extended for Invoke Python and tested.",
        ],
        ["G-S03", "PH0-T18"],
        "Re-scoped: the TypeScript SDK is now the core (Phase 0); this issue is the Python SDK, the second first-class SDK.",
    ),
    (
        "PH1-T03",
        28,
        "Healing rung 1: alternate fingerprint strategies",
        "CAP-12 · ADR-005",
        ["healing"],
        "Recover moved or renamed elements without any model call.",
        [
            "Mutation tests on fixtures (renamed id, changed label, moved field) are recovered only when the post-condition passes.",
            "Heals are recorded in the trace; production never rewrites the committed lockfile.",
            "A heal is accepted only when the step's `postCondition` passes (folded in from PH1-T02, whose other check, `postCondition` as a structured step error, shipped in PH0-T16).",
        ],
        ["PH0-T16"],
        None,
    ),
    (
        "PH1-T04",
        29,
        "Healing rung 2: structural diff against the last good snapshot",
        "CAP-12 · ADR-005",
        ["healing"],
        "Recover from layout changes by diffing trees.",
        ["Mutation set for layout changes; success rate recorded in CI output."],
        ["PH1-T03"],
        None,
    ),
    (
        "PH1-T05",
        50,
        "Desktop on Windows (agent-desktop, UIA)",
        "CAP-07",
        ["desktop"],
        "Windows desktop automation, the main target of enterprise RPA.",
        [
            "Passes the Provider TCK against a WinForms fixture.",
            "Verified in a budgeted, batched `workflow_dispatch` Windows run (or on a cloud VM or a public-repo runner if the budget changes); artifacts uploaded.",
        ],
        ["PH0-T18"],
        "Swapped with Phase 0 for the CI budget: macOS is now the Phase 0 desktop target (#18) and Windows moves here.",
    ),
    (
        "PH1-T06",
        52,
        "Desktop on Linux (agent-desktop, AT-SPI)",
        "CAP-07",
        ["desktop"],
        "Linux desktop automation.",
        ["Passes the Provider TCK on ubuntu-latest with Xvfb."],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T07",
        None,
        "Screenshot provider with coordinate fallback",
        "CAP-08",
        ["desktop"],
        "Capture and coordinate actions for UIs with no accessibility tree.",
        [
            "Window and region capture; masked regions honoured.",
            "Coordinate click and type; passes the applicable TCK subset.",
        ],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T08",
        33,
        "Local encrypted vault and OS keychain",
        "CAP-20",
        ["security"],
        "A built-in secret store plugin.",
        [
            "Encrypted local store and OS keychain backends behind the `secrets` plugin capability.",
            "Artifact scan test stays green.",
        ],
        ["PH0-T10"],
        None,
    ),
    (
        "PH1-T09",
        31,
        "Trace bundle and OpenTelemetry export",
        "CAP-21",
        ["traces"],
        "A portable record of every run.",
        [
            "Trace bundle with code location, tree diffs, screenshots, network and model cost.",
            "OpenTelemetry export; secrets masked.",
        ],
        ["PH0-T11"],
        None,
    ),
    (
        "PH1-T10",
        32,
        "Trace viewer v1",
        "CAP-21",
        ["traces"],
        "Inspect failed and healed runs.",
        ["Opens a trace bundle and shows steps, snapshots and heals side by side.", "UI tests on the viewer."],
        ["PH1-T09"],
        None,
    ),
    (
        "PH1-T11",
        35,
        "`ottie fix <run-id>` v1",
        "CAP-21",
        ["mcp", "healing", "cli"],
        "Let a coding agent repair a failed run.",
        [
            "Rebuilds the failing screen from the trace, lets the agent patch code or lockfile, re-runs the step.",
            "Integration test on a mutated fixture.",
        ],
        ["PH1-T09", "PH1-T03"],
        None,
    ),
    (
        "PH1-T12",
        21,
        "API steps from OpenAPI specs",
        "CAP-25",
        ["api"],
        "APIs before UIs: typed API steps.",
        ["Generates typed steps from an OpenAPI spec, reusing flow secrets.", "Tests against a local mock API."],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T13",
        22,
        "Excel helpers",
        "CAP-26",
        ["docs-helpers"],
        "Read and write spreadsheets in flows.",
        ["Fixture-based tests for read, write and formulas."],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T14",
        23,
        "Documents service, LiteParse adapter and document activity pack",
        "CAP-26 · ADR-006",
        ["docs-helpers", "plugins"],
        "A `documents` service (ADR-006) with LiteParse as the first provider, so flows and our own activities (`ai.extract`, PDF and Office helpers) never depend on one parser.",
        [
            "`documents` contract in `@ottie-ai/protocol`: parse to text, Markdown, tables and positioned text; page screenshots; a complexity check; versioned like every service.",
            "LiteParse adapter (Apache-2.0, pinned version) passes a contract test suite on fixture PDFs, scanned images and an Office file; Office formats documented as needing LibreOffice on the worker.",
            "Parsing runs with a hard timeout and out of process (LiteParse worker pool or a stdio host): a malformed fixture PDF cannot crash or hang the run.",
            "Activity pack with `pdf.parse`, `pdf.toMarkdown`, `pdf.needsOcr`, `pdf.screenshot`, usable without code changes when the profile switches to another provider (proved with a second, stub provider).",
            "Cloud parsers are never a default; a flow can use one only when its model policy allows documents to leave the machine. LiteParse's optional OCRia-nano-1 models stay off until their licence is reviewed.",
        ],
        ["PH0-T18", "G-D02"],
        "Re-scoped per ADR-006: a replaceable `documents` service with LiteParse as the first provider, instead of our own PDF helpers.",
    ),
    (
        "PH1-T15",
        24,
        "Email helpers: IMAP/SMTP and Microsoft Graph",
        "CAP-26",
        ["api", "docs-helpers"],
        "Send and read email in flows.",
        ["Tests against local IMAP/SMTP test servers and a Graph mock."],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T16",
        34,
        "`ottie test`: run flows against recorded snapshots",
        "CAP-27",
        ["testing"],
        "Flows are tested like code.",
        ["Runs flows in CI against recorded snapshots and fixture apps.", "Used by the ten reference automations."],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T17",
        25,
        "AI step primitives and model provider layer",
        "CAP-28",
        ["sdk", "ai"],
        "Explicit, typed AI steps.",
        [
            "`ai.extract` and `ai.classify` with Zod/Pydantic outputs and confidence.",
            "Counted in the model-call metric; tests use recorded responses, no live model in CI.",
        ],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T18",
        None,
        "Plugin hooks and single-file plugins",
        "CAP-10 · ADR-003",
        ["plugins"],
        "Guards and extensions in one file.",
        [
            "`beforeAction`, `afterAction`, `onTargetNotFound` hooks; single files in `.ottie/plugins/`.",
            "Example guard plugin with tests.",
        ],
        ["PH0-T18"],
        None,
    ),
    (
        "PH1-T19",
        36,
        "Ten reference automations with tests",
        "—",
        ["examples"],
        "Realistic examples that prove the product.",
        [
            "Ten automations (invoice entry, report download, onboarding and others) in TypeScript and Python, each with tests, green in CI on their OS.",
            "Each lives in `examples/reference/<id>/` with an `automation.json` (id, title, targets, a test command per SDK), as the Phase 1 exit suite defines it (`examples/phase1-exit/README.md`, PH1-T22), so the exit suite finds and runs it.",
        ],
        ["PH1-T01", "PH1-T16"],
        None,
    ),
    (
        "PH1-T20",
        16,
        "Quickstart and concepts docs",
        "—",
        ["docs"],
        "Users can start without help.",
        ["Quickstart verified by a CI job that runs its commands.", "Concepts: steps, lockfiles, plugins, healing."],
        ["PH1-T01"],
        None,
    ),
    (
        "PH1-T21",
        37,
        "Public alpha release (npm and PyPI)",
        "—",
        ["infra", "docs"],
        "Ship the alpha.",
        [
            "Release pipeline publishes npm packages and platform wheels.",
            "Install tests from the published packages: Linux in CI, macOS locally, Windows in one batched run.",
        ],
        ["PH1-T19", "PH1-T20", "PH1-T23"],
        None,
    ),
    (
        "PH1-T22",
        None,
        "Phase 1 exit test suite",
        "—",
        ["testing"],
        "The automated test whose green run proves Phase 1 is done.",
        [
            "All ten reference automations green on their OS in both SDKs (Windows in one budgeted batched run).",
            "Mutated fixtures recovered by rungs 1–2 with post-conditions passing.",
            "Clean installs from npm and PyPI on all three OSes.",
        ],
        ["PH1-T21", "PH1-T04"],
        None,
    ),
]
for k, n, t, links, a, g, c, d, cm in P1:
    add(
        k,
        n,
        "1",
        t,
        links,
        a,
        g,
        c,
        "Link the CI run(s) and relevant artifacts (trace, screenshot, benchmark) in this issue.",
        deps=d,
        comment=cm,
    )


add(
    "PH1-T23",
    None,
    "1",
    "Release supply chain: SBOM, signing, provenance, scanner readiness",
    "CAP-01 · Threat Model T4",
    ["infra", "security"],
    "Enterprise users and their scanners inspect what we publish. Re-scoped on 2026-12-03: we no longer bundle Node (ADR-001 amendment), so there is no embedded runtime for us to patch; users run their own Node.",
    [
        "Every release publishes a CycloneDX SBOM of the npm packages and the Python package, with all their dependencies; VEX statements for findings that do not apply.",
        "npm packages are published with provenance, and the Python package with PyPI Trusted Publishing and build-provenance attestations; checksums published.",
        "CI scans the published packages' dependency trees with an open-source scanner (for example Trivy or Grype) and fails on high or critical findings.",
        "The supported Node versions are documented, and `ottie doctor` warns about a Node release with known security fixes pending.",
    ],
    "Link a release run with the SBOM, attestations, signatures and a clean scan report attached.",
    deps=["PH1-T01"],
)

add(
    "PH1-T43",
    None,
    "1",
    "Install: `ottie doctor`, an install guide, and a one-line install script",
    "CAP-01 · ADR-001",
    ["infra", "docs"],
    "Python users need Node and the Ottie CLI (ADR-001 amendment of 2026-12-03). Installing should be one command for most people, a documented manual path for everyone else, and an offline path for locked-down machines; and anyone should be able to check a machine and see exactly what to fix.",
    [
        "`ottie doctor` checks Node (22.18 or later), the CLI, the project and its plugins, the web driver and Playwright's Chromium, the desktop driver and the macOS Accessibility and Screen Recording permissions, and the Python SDK; it prints the exact fix for each problem, offers `--json`, and exits non-zero when something required is missing.",
        "An Install guide in the docs: requirements, a manual install step by step (each with its command and how to check it), an offline install (an internal npm mirror or pre-downloaded packages, `OTTIE_KERNEL`), and the script.",
        "A one-line install script for macOS and Linux (`curl ... | sh`) and Windows (PowerShell): short and readable, pinned versions, no sudo by default, `--dry-run`, safe to run twice; it checks Node and offers the platform package manager only with consent, installs the CLI (and optionally Chromium and the Python SDK), and ends with `ottie doctor`. It needs the published package names (PH1-T26).",
        "Tests: `doctor` checks pass and fail with the right fixes; the script runs end to end in a clean Linux container in CI and on a Mac locally, with `--dry-run` covered.",
    ],
    "Link the PR, the CI run of the script in a clean container, and the guide.",
    deps=["PH1-T01", "PH1-T26"],
)


add(
    "PH1-T45",
    None,
    "1",
    "Coding agents: MCP setup for each agent, and installable agent skills",
    "CAP-01 · ADR-006",
    ["docs", "mcp"],
    "Ottie is written by coding agents, so connecting one must be copy-paste and the agent must know how to write a correct flow. Many projects now ship Agent Skills (agentskills.io) installable with `npx skills add`; Ottie should too, and they must work in agents without MCP (pi) through the CLI.",
    [
        "Docs: a Coding agents section with an overview and walkthrough, the MCP server's options, allow-list and tools, and the exact config for Claude Code, Codex, Cursor, VS Code, GitHub Copilot CLI, opencode, Gemini CLI and Antigravity.",
        "Agent skills in `skills/` (agentskills.io format): set up Ottie, write a flow (TypeScript and Python), fix a failed run; installable with `npx skills add gurvinder-dhillon/ottie`.",
        "The MCP `run` tool is held to the session allow-list, like `retry_run` (Threat Model T2), so the docs' default-deny promise is true.",
        "Tests: every skill passes the spec; its TypeScript flows typecheck against the SDK; every MCP config on the page starts the server, lists its tools and enforces its allow-list; the skill and the docs page carry the same configs.",
    ],
    "Link the PR, the CI run of the skills check, and the docs pages.",
    deps=["PH1-T20", "PH0-T15"],
)

add(
    "PH1-T46",
    None,
    "1",
    "User docs: guides, references and llms.txt",
    "CAP-01",
    ["docs"],
    "After the Quickstart and concepts, a user needs task guides and complete references, and their coding agent needs the docs as plain text.",
    [
        "Guides: web, desktop, APIs, documents/Excel/email, testing, healing, traces and debugging, secrets, running in production, and Python.",
        "References: the CLI (every command and flag), configuration, environment variables and the Python SDK API.",
        "`llms.txt` and `llms-full.txt` are published with the docs site.",
        "Tests: CI fails when a CLI flag, config field, environment variable or public Python name is missing from its reference, when a guide's flow does not typecheck, and when llms.txt misses a user page.",
    ],
    "Link the PR, the CI run of the checks, and the docs pages.",
    deps=["PH1-T20", "PH1-T45"],
)

# ---------------- Phases 2-4 (epics) ----------------
add(
    "PH1-T24",
    None,
    "1",
    "Run queries, reports and metrics",
    "CAP-21 · ADR-007",
    ["runtime", "sdk"],
    "Let teams pull reports and build dashboards with their own tools: run queries on the executor contract, exports, and metrics through the `trace` service (ADR-007 §2.3). No analytics engine of our own.",
    [
        "The `executor` contract gains run queries filtered by project, environment, flow, status and time, with the journal as the default implementation and a conformance test any executor plugin can run.",
        "`ottie runs --json` and a CSV export of runs, steps and events.",
        "OpenTelemetry metrics through the `trace` service: runs, durations, failure and pause rates, `model_calls` and cost, verified against a local OpenTelemetry collector in CI.",
    ],
    "Link the PR, the CI run with the collector test, and an example dashboard screenshot from an open-source backend.",
    deps=["PH0-T23", "PH1-T09"],
)

add(
    "PH1-T25",
    None,
    "1",
    "Environment profiles",
    "CAP-20 · ADR-006 · ADR-007",
    ["runtime", "sdk"],
    "One flow runs on a laptop with `.env` secrets and in production with a vault, without code changes: environments are profiles in the project configuration (ADR-007 §2.5).",
    [
        "Project configuration defines environments, each choosing its providers, secrets backend and settings; `ottie run --env <name>` selects one.",
        "Each run records its environment (PH0-T23), and a test proves that the same flow uses a different secrets plugin per environment.",
        "Configuration never holds secret values, only references (Threat Model T1).",
    ],
    "Link the PR and its CI run.",
    deps=["PH0-T23", "PH1-T08"],
)


add(
    "PH1-T26",
    None,
    "1",
    "Choose and apply the project name",
    "—",
    ["infra", "docs"],
    "The names `taskwright` (npm and PyPI) and the `@taskwright` npm scope belong to other projects, one of them an AI-agent orchestration product, so we cannot publish under them. Choose a name we can own, then rename everything in one pass before the public alpha. Moved from Phase 0 (it was PH0-T21) once the Phase 0 exit suite was green: the rename does not block the walking skeleton, but it must land before PH1-T21 (public alpha).",
    [
        "A name is chosen by the maintainer, and is free on npm (unscoped name and scope), on PyPI and as a GitHub organisation, with a basic trademark search recorded.",
        "One scripted rename covers code, packages, environment variables (`OTTIE_*`), the Python module, docs, templates, examples, lockfiles and schemas; a CI check fails if the old name reappears outside a short history note.",
        "The GitHub repository is renamed (GitHub keeps redirects), and the issue titles and bodies are updated.",
        "The full CI suite and the local crash and chaos tests pass after the rename.",
    ],
    "Link the rename PR, its CI run, and the output of the old-name check.",
    deps=["PH0-T20"],
)
add(
    "PH1-T27",
    None,
    "1",
    "Wait for an element's state or text",
    "CAP-03 · ADR-006",
    ["sdk"],
    "The Phase 0 agent eval had to write its own polling loop (`waitForText`) to wait for a confirmation. Add `locator.waitFor({ state, hasText, timeoutMs })` as a thin extension of the existing auto-wait loop; on web it delegates to Playwright's own `locator.waitFor`. Decision: no assertion library of our own (flows use `postCondition` and `waitFor`; tests use Vitest's `expect`).",
    [
        "`waitFor({ state: 'visible' | 'hidden' | 'attached' | 'detached', hasText })` on SDK locators, for every driver, with a clear timeout error.",
        "Web pushes down to Playwright's `locator.waitFor` and text matching where PH1-T30 lands; desktop uses the snapshot loop.",
        "The exit flow and the agent-eval prompt need no hand-written polling; the agent eval is re-run to show it.",
    ],
    "Link the PR, its CI run, and the re-run agent-eval evidence.",
    deps=["PH0-T16"],
)
add(
    "PH1-T28",
    None,
    "1",
    "Desktop selectors by accessibility identifier",
    "CAP-07 · ADR-006",
    ["desktop"],
    "In the Phase 0 agent eval the desktop snapshot showed no `id` for the fixture's labels, although the app sets accessibility identifiers and our adapter maps `identifier` to `automationId`; the agent fell back to `role=text >> nth(3)`. Make `id=` work on desktop the way `data-testid` does on the web, by wrapping what agent-desktop offers (or reporting it upstream), not by building our own accessibility layer.",
    [
        "Find why agent-desktop's snapshot omits the macOS AXIdentifier for these nodes (an option, a version, or an upstream gap); fix it in the adapter or open an upstream issue and record the outcome.",
        "`id=submission-status` selects the fixture's status label; the authoring MCP snapshot shows `id=` for desktop nodes.",
        "The exit flow uses `id=` selectors on desktop; the macOS provider TCK and exit suite stay green (local macOS run attached).",
    ],
    "Link the PR, a local macOS run of the provider and exit tests, and any upstream issue.",
    deps=["PH0-T08", "PH0-T15"],
)
add(
    "PH1-T29",
    None,
    "1",
    "Plugin factory contract for configured plugins",
    "ADR-003 · ADR-006",
    ["plugins"],
    "The CLI's plugin loader special-cases our own packages by export name (`createPlaywrightProvider`, `createAgentDesktopProvider`) and treats any plugin whose name contains `secrets` as a secrets plugin, so a community driver cannot receive the secret resolver. Define one factory contract every plugin package can implement.",
    [
        "A plugin package may export `createPlugin(context)`, where the context carries the driver secret resolver and the plugin's configured options; first-party plugins implement it.",
        "The CLI loader uses only the contract (or a default `DefinedPlugin` export): no package names, no name-based secrets detection; secrets providers are recognised by the `secrets` service they declare.",
        "A community-style driver from the `driver-plugin` template receives the secret resolver and types a secret in a test; the template and docs show the factory.",
    ],
    "Link the PR and its CI run.",
    deps=["PH0-T24"],
)
add(
    "PH1-T30",
    None,
    "1",
    "Web locators push down to Playwright",
    "CAP-03 · CAP-06 · ADR-006",
    ["web"],
    "ADR-006 decided that locators push down to Playwright's own locators on the web, but the web driver reports `nativeQueryPushdown: false` and every web action goes through our snapshot matching. Reuse Playwright's mature locator engine, auto-wait and actionability checks for web targets; keep our snapshot engine for desktop and other drivers.",
    [
        "Role, name, text and id selectors on web targets resolve through Playwright locators (`getByRole`, `getByText`, test ids), with Playwright's auto-wait and actionability.",
        "Selectors behave the same on web and desktop for users (same syntax, same errors); the provider TCK and the Phase 0 exit suite stay green.",
        "A benchmark compares the time per web action before and after.",
    ],
    "Link the PR, its CI run (web-fixtures) and the benchmark numbers.",
    deps=["PH0-T07", "PH0-T06"],
)
add(
    "PH1-T31",
    None,
    "1",
    "Authoring MCP server on the official MCP TypeScript SDK",
    "CAP-05 · ADR-006",
    ["mcp"],
    "ADR-006 decided to wrap the official MCP TypeScript SDK for our MCP servers, but the authoring server implements the protocol by hand (`initialize`, `tools/list`, JSON-RPC framing). Move it onto the SDK so protocol upgrades, transports and capabilities come from upstream instead of our own code.",
    [
        "The server uses `@modelcontextprotocol/sdk` (MIT, pinned), with the reason recorded in the PR; our hand-written protocol code is removed.",
        "Tools, the allow-list (Threat Model T2) and the untrusted-data framing of snapshots are unchanged; the existing server, browser and macOS tests pass, driven by the SDK's client.",
        "The Phase 0 agent eval is re-run against the new server and passes.",
    ],
    "Link the PR, its CI run, and the re-run agent-eval evidence.",
    deps=["PH0-T14", "PH0-T15"],
)


add(
    "PH1-T32",
    None,
    "1",
    "Chaos test: a plugin process outlived its run once under load",
    "CAP-09 · ADR-003",
    ["plugins", "testing"],
    "During the full local suite for PH1-T30 (31 packages testing in parallel, with browsers), the PH0-T04 chaos test failed once: a tracked process (`[36445]`) was still alive 3 s after its run was killed. It passed 11 of 11 times afterwards, isolated and under browser load. A flaky chaos test could hide a real orphan race, so find out which it is.",
    [
        "Reproduce under sustained load (a loop with parallel CPU and process load), and record which process survived (worker, plugin or grandchild) and for how long.",
        "If it is a real race (for example a kill landing between spawn and registration of the cleanup), fix it in the host and add a test that pins the window; if it is reaping latency, size the grace period from measurements and document why.",
        "The chaos test passes 100 runs in a row under load.",
    ],
    "Link the PR, the reproduction notes and the 100-run log.",
    deps=["PH0-T04"],
)


add(
    "PH1-T33",
    None,
    "1",
    "Playwright interop: existing Playwright code and tests run with Ottie",
    "CAP-01 · CAP-06",
    ["sdk", "web"],
    "Every Playwright user should be able to adopt Ottie with almost no effort. Today the SDK does not expose the Playwright `Page`, so existing Playwright code cannot run inside a durable step, and there is no Playwright Test fixture although the usage docs promise one.",
    [
        "A step can use the raw Playwright `Page` of a web target (for example `page.playwright()`), so existing Playwright code runs unchanged inside `ctx.step` and becomes durable and resumable; secrets still go through references.",
        "A Playwright Test fixture gives tests an Ottie runtime (`test.use`), so QA teams can mix Ottie desktop steps into existing Playwright tests.",
        "A migration guide shows a Playwright script and a Playwright test before and after, and states what Ottie adds (durability, desktop, secrets, identity, healing, MCP authoring) and what stays the same.",
        "Tests: a stock Playwright snippet runs inside a step and resumes after a crash without repeating; the fixture runs in a sample Playwright Test project in CI.",
    ],
    "Link the PR, its CI run (web-fixtures), and the guide.",
    deps=["PH0-T16", "PH1-T30"],
)
add(
    "PH1-T34",
    None,
    "1",
    "Desktop capability matrix and build plan",
    "CAP-07 · ADR-006",
    ["desktop", "docs"],
    "ADR-006 §11: we depend on agent-desktop (maintained by Vercel) and build what it lacks ourselves; PlatynUI, pyjab, Terminator and cua-driver are references only. Make the gap explicit so each missing capability has an owner.",
    [
        "A capability matrix in `docs/architecture/` lists desktop capabilities (one row each: selectors and identifiers, XPath queries, Java Swing, SAP GUI, terminals, Windows UIA edge cases, Linux AT-SPI, background actions, screenshots and grounding, recorder), with agent-desktop's support, the reference project we learn from, our status, and the owning ticket.",
        "Every gap has a ticket (new ones created from the matrix), each stating what upstream reported and whether we build it in the adapter or as a first-party plugin.",
        "`docs/architecture/reference-libraries.md` and the issues' reuse pointers match ADR-006 §11 (references, not dependencies).",
    ],
    "Link the PR with the matrix and the issues it created.",
    deps=["PH0-T08"],
)


add(
    "PH1-T35",
    None,
    "1",
    "Library mode: drive an app from one function, without the runtime",
    "CAP-01 · CAP-07",
    ["sdk"],
    "Someone who only wants to type into and read from a desktop or web app inside their own code (a UiPath workflow, a script, a LangGraph node) should not need a kernel, a journal or a config. Today the SDK requires an executor, and using the drivers directly is low-level and undocumented.",
    [
        "`@ottie-ai/sdk` offers `desktop.launch(app)` and `web.open(url)` with no kernel or journal to set up: `await using app = await desktop.launch('…')`, then the same locators (`fill`, `click`, `textContent`, `waitFor`), secrets by reference, and the app closed when disposed (AGENTS.md §7).",
        "From the CLI and from a script for tools that can only run a process (`ottie run … --json`, or a library-mode script printing JSON). The Python version (`ottie.web`, `ottie.desktop`) moved to PH1-T01.",
        'A guide, "Use Ottie from UiPath" (start a process running the CLI or a library-mode script), with a tested example.',
        "Tests: library mode fills and reads the web fixture in CI and the macOS fixture locally, and leaves no app or browser running.",
    ],
    "Link the PR, its CI run, a local macOS run, and the guide.",
    deps=["PH0-T16"],
)
add(
    "PH1-T36",
    None,
    "1",
    "Use Ottie from your orchestrator: guides and tiny adapters",
    "CAP-22 · ADR-006 · ADR-007",
    ["sdk", "docs"],
    "People build complex workflows in Temporal, Airflow, LangGraph, Google ADK, the Vercel Workflow SDK or UiPath. Ottie should drop into each as a library inside their nodes, with no adapter to maintain beyond a thin one where it helps. Replacing our executor with Temporal or a Workflow SDK World stays PH4-T01.",
    [
        "One tested example and guide each for: a LangGraph node, a Google ADK tool or agent, a Temporal activity, an Airflow task, a Vercel Workflow SDK step, and a UiPath workflow (via PH1-T35), each running an Ottie flow or a library-mode call against the fixtures.",
        "Any adapter is thin (ADR-006 §11): it maps the orchestrator's unit of work onto `createRuntime().run()` or library mode and passes run identity (trigger kind and id) through; no re-implemented orchestration.",
        "The examples run in CI where the orchestrator runs without a server (the others locally, with evidence attached); orchestrator SDKs stay out of core packages.",
    ],
    "Link the PR, the CI runs and the guides.",
    deps=["PH0-T16", "PH0-T23", "PH1-T35"],
)

add(
    "PH1-T37",
    None,
    "1",
    "Child runs: one flow calls another durably (`ctx.callFlow`)",
    "CAP-16 · ADR-004 · ADR-007",
    ["sdk", "journal"],
    "A flow cannot start another flow and depend on its result durably. Calling the other flow's code inline loses its own run, history and identity; chaining through the CLI or an outside orchestrator loses resume. ADR-007 already says fan-out is expressed as child runs; this brings the single-machine part forward from PH3-T01. Queues stay PH3-T03, remote dispatch stays PH3-T01.",
    [
        "`ctx.callFlow(name, flow, input)` starts the child as its own run, with a run id derived from the parent run and the step name, and returns its typed result. The call is journaled in the parent like a step.",
        "Resume: a parent killed while the child runs resumes the same child (not a new one); a completed child is never re-run; added as cases to the ADR-004 contract suite (crash test) with no duplicate side effects.",
        "A failed or paused child surfaces in the parent as a structured step error or a pause; resolving the child and resuming the parent continues from there.",
        'Run identity: the child records trigger `{ kind: "flow", id: <parent run id> }`; `listRuns` and `ottie runs` can show a parent\'s children.',
        "ADR-004 amended (by a maintainer) for child runs; the SDK reference and a guide section document `callFlow`.",
    ],
    "Link the PR, its CI run and the crash-test output.",
    deps=["PH0-T05", "PH0-T16", "PH0-T22", "PH0-T23"],
)

add(
    "PH1-T38",
    None,
    "1",
    "Keep CI within the lowest plan's minutes",
    "AGENTS.md rule 3",
    ["infra"],
    "On 2026-12-02 and 2026-12-03, CI used about 300 billed minutes a day, which uses up a 2,000-minute month in about a week. Two causes need no loss of coverage: the web-fixtures job's apt step (normally 12 s, with a tail of 3 to 9 minutes on slow mirrors, once hitting the job timeout), and the Python job (about 10 s, billed as a full minute) running on every TypeScript change.",
    [
        "web-fixtures installs Chromium's OS packages only when `ldd` reports a missing library, so a slow apt mirror no longer costs minutes.",
        "The Python lint and tests run in their own workflow, only when Python files, `pyproject.toml` or `uv.lock` change.",
        "The billed minutes per job before and after are recorded in the PR (job durations rounded up to a minute), and the remaining options (for example skipping re-runs on main after a merge) are listed for a maintainer to decide.",
    ],
    "Link the PR, a web-fixtures run showing the apt step skipped, and the before and after minutes.",
    deps=["PH0-T19"],
)

add(
    "PH1-T39",
    None,
    "1",
    "Authoring MCP server: repair tools for failed runs",
    "CAP-21 · ADR-005",
    ["mcp", "healing"],
    "A coding agent working through the authoring MCP server (`snapshot`, `try_step`, `run`) cannot use `ottie fix` (PH1-T11) without shelling out to the CLI. The server should offer the same repair loop as tools, within its existing default-deny allow-list.",
    [
        "`diagnose_run(run_id, flow?)` returns the same diagnosis as `ottie fix --json`: failed step and action, the flow's `file:line:column`, the failing screen from the trace, ranked candidates with suggested selectors, skipped heals and hints. It reuses `diagnoseRun`; no second implementation.",
        "`retry_run(run_id, flow)` re-runs the same run id with its journaled input after the agent patched the flow, under the server's allow-list (only allowed apps and URLs), and returns the outcome.",
        "Applying heals to the lockfile stays a human-reviewed step (`ottie fix --apply-heals`, ADR-005 §7): the server does not expose it, and the tool descriptions say so.",
        "Tests: an MCP client (the official SDK, in memory and over stdio) diagnoses a failed run on a mutated web fixture, patches the selector, and `retry_run` completes it; secrets stay masked in every tool result.",
    ],
    "Link the PR, its CI run, and an agent transcript or test output showing the loop.",
    deps=["PH1-T11", "PH1-T31"],
)

add(
    "PH1-T40",
    None,
    "1",
    "Desktop native query and wait pushdown (agent-desktop find / wait)",
    "CAP-07 · ADR-006",
    ["desktop"],
    "`agent-desktop@1.4.0` already exposes native `find` (`--native-id`, `--role`, `--name`, `--value`, `--text`, `--state`, `--root`) and `wait` (`--element`, `--wait-for`, `--wait-for-gone`). Wire them into `@ottie-ai/provider-agent-desktop` (`DriverProvider.query` and `waitFor`) so desktop locators avoid full snapshots on every poll.",
    [
        "`@ottie-ai/provider-agent-desktop` implements `DriverProvider.query` (`agent-desktop find`) and `DriverProvider.waitFor` (`agent-desktop wait` / `--wait-for`) for supported selectors, falling back to snapshot matching when a selector has no native equivalent.",
        "Unit tests with the mock runner prove pushdown calls `find` / `wait` without taking a snapshot, and falls back cleanly on unsupported selectors.",
        "Local macOS integration test against `TaskwrightFixture.app` proves `id=submission-status` and `waitFor` run through native pushdown with zero snapshots, with before/after latency recorded.",
    ],
    "Link the PR, its CI run, and local macOS integration + benchmark output.",
    deps=["PH1-T28", "PH1-T34"],
)

add(
    "PH1-T41",
    None,
    "1",
    "Desktop secondary surfaces, scroll/context actions, and headless refusal handling",
    "CAP-07 · ADR-006",
    ["desktop"],
    "`agent-desktop@1.4.0` is headless-first by default, requires `--surface <name>` for secondary surfaces (`sheet`, `popover`, `menu`, `menubar`, `alert`), and returns structured `POLICY_DENIED` refusals when an action needs `--headed`. Surface these cleanly in `@ottie-ai/provider-agent-desktop` without ever auto-escalating to `--headed`.",
    [
        "`@ottie-ai/provider-agent-desktop` forwards optional `surface` on `snapshot` and maps `scroll`, `right-click`, and `double-click` actions.",
        "Headless refusals (`POLICY_DENIED` / `headed_required`) return structured results explaining that explicit opt-in `--headed` is required; the adapter never auto-switches to `--headed`.",
        "Unit tests and a local macOS fixture test verify secondary surface snapshotting and headless refusal reporting with zero focus theft on default actions.",
    ],
    "Link the PR, its CI run, and local macOS test output.",
    deps=["PH0-T08", "PH1-T34"],
)

add(
    "PH1-T42",
    None,
    "1",
    "One-call local runtime in the SDK (`createLocalRuntime`)",
    "CAP-01 · ADR-006",
    ["sdk"],
    "To run a flow from code today a developer imports `OttieKernel` from `@ottie-ai/core`, registers the journal, a secret store and the drivers by hand, then calls `createRuntime({ kernel })`. Found by the Phase 1 exit suite (PH1-T22): its clean-install smoke test needs a second package import before the first flow can run. The quickstart (PH1-T20) should need one import and one call.",
    [
        "`@ottie-ai/sdk` offers `createLocalRuntime({ journal?, secrets?, drivers?, project?, environment?, trace?, plugins? })`: a kernel with the journal (default `.ottie/journal.db`), environment secrets, and the web and desktop drivers loaded on first use (optional peer dependencies, as library mode does), returning a runtime with `run`, `resolvePause`, `children`, `events` and `dispose` (and `await using`).",
        "It reuses `ottie.config.json` plugin and profile loading where it applies (PH0-T24, PH1-T25), so a flow behaves the same from code and from `ottie run`; no second plugin loader.",
        "`createRuntime({ kernel })` stays for full control; the README, the SDK reference and the quickstart lead with `createLocalRuntime`.",
        "Tests: a flow runs end to end with only `@ottie-ai/sdk` imported (web flow in CI, desktop on a Mac), and the Phase 1 exit suite's clean-install smoke test drops its `@ottie-ai/core` import.",
    ],
    "Link the PR, its CI run and the updated quickstart snippet.",
    deps=["PH0-T16", "PH1-T35", "PH1-T22"],
)


def epic(key, num, phase, title, links, areas, outcome, proof, comment=None):
    add(key, num, phase, title, links, areas, outcome, [], proof, kind="epic", comment=comment)


epic(
    "PH2-T01",
    30,
    "2",
    "Healing rung 3: small-model element match",
    "CAP-12",
    ["ai", "healing"],
    "Recover elements a deterministic rung cannot, using a small model on the accessibility tree.",
    "Mutation benchmark shows added recoveries over rungs 1–2; model calls counted and budgeted.",
)
epic(
    "PH2-T02",
    47,
    "2",
    "Healing rungs 4–6 and healing pull requests",
    "CAP-08 · CAP-12",
    ["healing"],
    "Local vision grounding, budgeted frontier model on redacted screenshots, then a person; accepted heals open reviewed pull requests.",
    "Exit test: mutated fixture healed with post-condition passing and a PR opened with lockfile diff and evidence.",
)
epic(
    "PH2-T03",
    44,
    "2",
    "PII redaction, per-flow model policy and Threat Model v1",
    "CAP-24",
    ["ai", "security"],
    "Nothing sensitive leaves the machine without policy; threat model covers prompt injection and heal permissions.",
    "Redaction tests on fixture screens; policy tests block external models where configured.",
)
epic(
    "PH2-T04",
    46,
    "2",
    "Recorder to code",
    "CAP-13",
    ["sdk", "mcp"],
    "Record human web and desktop actions into idiomatic TypeScript or Python plus lockfile.",
    "Recorded fixture sessions produce code that passes its own tests.",
)
add(
    "G-S07",
    None,
    "2",
    "Spike: a Java agent inside the app as the Swing/AWT driver",
    "ADR-006 · CAP-14",
    ["desktop"],
    "Decide whether PH2-T05 drives Java Swing/AWT apps with a small Java agent loaded into the app's own JVM (`-javaagent`, or `JAVA_TOOL_OPTIONS` for native launchers) instead of a Windows-only Java Access Bridge sidecar. The agent reads the Swing tree and acts on Swing's event thread, so it needs no real input, works on every OS and is testable on ubuntu CI. It only reaches apps Ottie launches, which AGENTS.md section 7 already requires. Runs on Linux CI only: nothing Java runs on the maintainer's Mac.",
    [
        "`spikes/java-agent/`: a zero-dependency agent jar compiled with `--release 8`, and a minimal Swing app (text fields, a button, a table, a tree, a modal dialog, a custom-rendered cell).",
        "On ubuntu CI under Xvfb, with the app launched with the agent on Temurin 8, 11, 17, 21 and 25 in one job: the agent returns the component tree (role, name, `getName()`, class, bounds, state) over a local socket authenticated with a one-time token; fills the fields and clicks the button through Swing (no OS input); reads the result; selects a table row and a tree node; handles the modal dialog; paints the app's own window to a PNG.",
        "The same works with the agent injected through `JAVA_TOOL_OPTIONS` into an app started from a jpackage native launcher.",
        "The agent never opens a non-loopback socket, refuses a wrong token, writes nothing to disk and logs no field values.",
        "Results committed as JSON in `spikes/java-agent/results/`; the decision, the reason for building our own (no maintained upstream drives Swing on every OS; agent-desktop has no Java Access Bridge support) and the threat model addition are recorded in ADR-006 and `docs/architecture/threat-model.md`.",
        "Windows: at most one hosted run, triggered by the maintainer, confirms a 32-bit Java 8 and a 64-bit Java 21 on Windows, or the reason it is not needed is recorded.",
    ],
    "Link the Linux CI run with the per-JDK results and the merged PR with the ADR and threat model updates.",
    kind="spike",
)
epic(
    "PH2-T05",
    None,
    "2",
    "Java Swing/AWT provider (Java agent inside the app)",
    "CAP-14",
    ["desktop"],
    "Automate Java Swing/AWT apps on every OS through a Java agent Ottie loads into apps it launches (decided by G-S07), with locators, healing, the lockfile and traces unchanged. Java 8 or later. A Java Access Bridge sidecar for apps Ottie cannot launch is optional and later.",
    "A Swing fixture passes the provider TCK on Linux CI across Java 8 to 25; a flow against Apache JMeter is healed across two JMeter releases; one budgeted Windows run confirms Windows.",
    comment="Rescoped after G-S07: a Java agent inside the app replaces the Windows-only Access Bridge sidecar as the primary design.",
)
add(
    "PH2-T10",
    None,
    "2",
    "Java agent and Swing fixture as product code",
    "ADR-006 · CAP-14",
    ["desktop"],
    "Turn the G-S07 spike into product code: the agent jar (Java 8 bytecode, no dependencies) in `plugins/provider-java/agent/`, and a Swing fixture in `fixtures/java-swing/` with mutation modes for healing tests, like the web fixture. Built and tested on ubuntu CI only; nothing Java runs on the maintainer's Mac.",
    [
        "The agent from `spikes/java-agent` moves to `plugins/provider-java/agent/`, built with `javac --release 8 -Werror` in CI only (not part of `pnpm build`), with its SHA-256 recorded beside the jar.",
        "The protocol gains what the provider needs: a node's `role`, `name`, `value`, `states`, `bounds`, `actions`, `componentName` and `className`; `windows`, `snapshot`, `read`, `click`, `fill`, `select`, `expand`, `screenshot`, `wait`; errors with stable codes. A protocol version is exchanged in the hello.",
        "`fixtures/java-swing/`: the spike's controls plus a combo box, a check box, tabs and a menu, and mutation modes (renamed labels, moved fields, a changed component name) selected by an argument.",
        "Every check from the G-S07 harness becomes an automated test, run on Temurin 8, 11, 17, 21 and 25 in one ubuntu job, including the refusals, password masking and no files written.",
        "`spikes/java-agent/` is deleted in this PR, and its workflow is replaced by the plugin's.",
    ],
    "Link the CI run across the five JDKs.",
    deps=["G-S07"],
)
add(
    "PH2-T11",
    None,
    "2",
    "Java driver plugin: launch, snapshot and actions behind the driver contract",
    "ADR-006 · CAP-14",
    ["desktop", "plugins"],
    "`@ottie-ai/provider-java`: a driver plugin that launches a Java app with the agent and maps its tree onto Ottie's snapshot, so locators, `ctx.desktop`, traces and the Python SDK work unchanged.",
    [
        "The package becomes publishable: the agent jar ships inside it with its checksum, and the release workflow builds the jar with a pinned JDK.",
        "`ctx.desktop.launch()` starts a Java app from a jar, a class path or a native launcher (through `JAVA_TOOL_OPTIONS`). Ottie listens on loopback with a one-time token, waits for the agent's hello, and closes the app in `finally`.",
        "The agent's tree maps onto the protocol snapshot, so existing locators (`role=button[name='Submit']`, `id=` from `getName()`) resolve. Actions use the agent, never OS input.",
        "The driver passes the provider TCK unchanged on Linux CI across Java 8 to 25.",
        "A runtime without `java.instrument` is detected, and the error says how to fix it. `ottie doctor` reports the Java runtimes it finds.",
        "Secrets typed with `ctx.secrets.ref` reach the agent only at the moment of typing and never appear in traces, logs or results (threat model T1 and T9).",
        "One budgeted Windows run, triggered by the maintainer, passes the TCK with a 32-bit Java 8, a 64-bit Java 21 and a jpackage `.exe` launcher.",
        "Docs: a Java desktop guide, the driver's README, and the capability matrix row marked done.",
    ],
    "Link the Linux TCK run, the Windows run and the guide.",
    deps=["PH2-T10"],
)
add(
    "PH2-T12",
    None,
    "2",
    "Java flagship: a real Swing app, healed across releases",
    "CAP-12 · CAP-14",
    ["desktop", "healing", "examples"],
    "Prove the Java driver on a real app: an example flow against Apache JMeter (Apache-2.0, Swing), recorded on one release and healed on the next.",
    [
        "`examples/java-jmeter`: a durable flow that builds and saves a small test plan in JMeter, launched by Ottie and closed in `finally`.",
        "The lockfile is recorded on one JMeter release; the same flow runs on the next release, and any broken locators are healed by rungs 1 and 2 with post-conditions passing.",
        "A scoreboard over 20 runs on Linux CI: success rate, model calls on clean runs (zero), heal success, time per run.",
        "Kill-and-resume mid-flow causes no duplicate side effects, checked through the saved file.",
    ],
    "Link the CI run with the scoreboard and the healed lockfile diff.",
    deps=["PH2-T11"],
)
epic(
    "PH2-T06",
    54,
    "2",
    "Network-to-API promotion",
    "CAP-15",
    ["sdk", "api"],
    "Turn UI steps into direct typed HTTP calls using captured traffic.",
    "Promoted steps pass the same tests as the UI steps they replace.",
)
epic(
    "PH2-T07",
    None,
    "2",
    "XPath structural queries",
    "CAP-04",
    ["sdk"],
    "Expressive structural queries for complex grids.",
    "Query test suite on web and desktop fixtures; benchmark recorded.",
)
epic(
    "PH2-T08",
    48,
    "2",
    "Healing benchmark, canary runs and AI step evaluation",
    "CAP-12 · CAP-28",
    ["ai", "testing"],
    "Published heal success rate and continuous evaluation of AI steps.",
    "Benchmark results published per release.",
)
epic(
    "PH2-T09",
    None,
    "2",
    "Phase 2 exit test suite",
    "—",
    ["testing"],
    "The automated test whose green run proves Phase 2 is done.",
    EXIT_TESTS["2"],
)

epic(
    "PH3-T01",
    7,
    "3",
    "Full journal: sleeps, signals, Postgres, remote dispatch",
    "CAP-16 · ADR-004",
    ["runtime"],
    "Long-running flows across workers on Postgres.",
    "ADR-004 contract suite passes on Postgres with remote workers.",
    comment="Re-scoped from Phase 0: Postgres arrives with the control plane; Phase 0 uses SQLite (ADR-004).",
)
epic(
    "PH3-T02",
    38,
    "3",
    "Control plane service with scheduler and triggers",
    "CAP-18",
    ["control-plane"],
    "A self-hostable service for schedules, webhooks and event triggers, implementing the `triggers` contract (ADR-006, ADR-007).",
    "Docker Compose integration tests.",
)
epic(
    "PH3-T03",
    39,
    "3",
    "Work queues with idempotency keys",
    "CAP-17",
    ["runtime", "control-plane"],
    "Transactional queues with priorities, retries and dead-letter replay.",
    "Queue contract tests including duplicate delivery.",
)
epic(
    "PH3-T04",
    41,
    "3",
    "Human task inbox and live takeover",
    "CAP-19",
    ["sdk", "control-plane"],
    "People approve, correct and take over runs, then hand back.",
    "2FA takeover end-to-end test.",
)
epic(
    "PH3-T05",
    43,
    "3",
    "Session and identity vault, external vault plugins",
    "CAP-20",
    ["security"],
    "Managed sessions and CyberArk / HashiCorp / AWS plugins.",
    "Vault plugin tests; artifact scan stays green.",
)
epic(
    "PH3-T06",
    42,
    "3",
    "RBAC, audit log and release approvals",
    "CAP-24",
    ["security", "control-plane"],
    "Who can run, change and approve what — recorded.",
    "Audit log assertions in the exit test.",
)
epic(
    "PH3-T07",
    40,
    "3",
    "Machine pool and unattended Windows workers",
    "CAP-07",
    ["control-plane"],
    "Workers that run unattended: locked screens, RDP, auto-logon, hardening guide.",
    "Unattended worker test in a budgeted Windows run or on a cloud VM.",
    comment="Re-scoped: sandbox snapshot-forking moved to PH4 (#55); this epic covers the worker pool and unattended Windows.",
)
epic(
    "PH3-T08",
    45,
    "3",
    "Run-time MCP server exposing flows as tools",
    "CAP-05",
    ["mcp"],
    "Other agents can call published flows as tools.",
    "MCP integration tests.",
)
epic(
    "PH3-T10",
    None,
    "3",
    "Workers contract and capacity-aware dispatch",
    "CAP-07 · ADR-007",
    ["control-plane", "infra"],
    "A `workers` service says where runs execute and what each place can do (web slots, desktop sessions, OS, apps, labels), so runs are dispatched to capacity and users bring their own machines and clouds (ADR-007 §2.2, §2.3).",
    "A conformance test passed by three providers: the local process, Docker, and one cloud sandbox; dispatch never puts two runs on one desktop session.",
)
epic(
    "PH3-T09",
    None,
    "3",
    "Phase 3 exit test suite",
    "—",
    ["testing"],
    "The automated test whose green run proves Phase 3 is done.",
    EXIT_TESTS["3"],
)

epic(
    "PH4-T01",
    51,
    "4",
    "Temporal executor, Airflow operator and ADK guide",
    "CAP-22",
    ["runtime"],
    "Adopt Ottie inside existing orchestrators.",
    "Temporal executor passes the ADR-004 contract suite.",
)
epic(
    "PH4-T02",
    None,
    "4",
    "Document AI and agent nodes on the durable log",
    "CAP-23",
    ["ai"],
    "Schema-validated document extraction and agent steps in the same journal.",
    "Recorded-response tests and eval results.",
)
epic(
    "PH4-T03",
    53,
    "4",
    "SAP GUI, Citrix and terminal drivers",
    "CAP-09",
    ["desktop"],
    "First-party or community drivers for the hardest enterprise surfaces.",
    "Each driver passes the TCK.",
)
epic(
    "PH4-T04",
    55,
    "4",
    "Sandbox fleets: log in once, fork many workers",
    "CAP-24",
    ["control-plane"],
    "Snapshot-forkable browser and desktop sandboxes.",
    "Fork test: N workers from one logged-in snapshot.",
)
epic(
    "PH4-T05",
    56,
    "4",
    "Plugin and domain pack registry",
    "CAP-24",
    ["sdk"],
    "A curated catalog with TCK badges.",
    "A registry plugin installs and passes the TCK in CI.",
)
epic(
    "PH4-T06",
    57,
    "4",
    "Generated low-code view of flows",
    "—",
    ["control-plane"],
    "A visual view generated from code, never the source of truth.",
    "Round-trip tests: code → view.",
)
epic(
    "PH4-T07",
    58,
    "4",
    "Process mining and SOP or video to automation",
    "—",
    ["ai", "traces"],
    "Draft flows from recorded work and documents.",
    "Eval on a benchmark set of SOPs.",
)
epic(
    "PH4-T08",
    59,
    "4",
    "Hosted cloud offering",
    "—",
    ["infra"],
    "Managed control plane, sandboxes and analytics dashboards as the sustainability model (ADR-007).",
    "Staging deployment passes the Phase 3 exit test.",
)
epic(
    "PH4-T09",
    None,
    "4",
    "Phase 4 exit test suite",
    "—",
    ["testing"],
    "The automated test whose green run proves Phase 4 is done.",
    EXIT_TESTS["4"],
)

CLOSE = {
    2: "Merged into #3 (PH0-T01: Monorepo, CI and repository basics) as part of reconciling issues with the new docs.",
    13: "Merged into #12 (PH0-T12: CLI: init, run, runs, dev) as part of reconciling issues with the new docs.",
    27: "Folded into #28 (PH1-T03). `postCondition` with a structured step error (`PostConditionError`) shipped in PH0-T16 (#5); the remaining check, healing accepts a heal only when the post-condition passes, is now an acceptance check of PH1-T03.",
    20: "Superseded: the desktop driver is now agent-desktop behind the DriverProvider contract (ADR-001). A pywinauto backend can return later as a community stdio plugin (ADR-003).",
}


# ---------------- Reference / reuse pointers (licences verified on GitHub, 2026-12-01) ----------------
# (repo or path, licence, level, why). Levels: depend | adapt (permissive only, attribution) | study (ideas only).
GH = "https://github.com/"
_terminator = (
    "mediar-ai/terminator",
    "MIT",
    "adapt",
    "Playwright-style chained selector DSL for desktop; Windows UIA edge cases",
)
_platyn_ns = (
    "imbus/robotframework-PlatynUI",
    "Apache-2.0",
    "study",
    "normalised UI namespaces (control, item, app, native)",
)
_platyn_xpath = (
    "imbus/robotframework-PlatynUI, branch `new_core`, `crates/xpath` (`platynui-xpath`)",
    "Apache-2.0",
    "adapt",
    "XPath 2.0 engine over UI trees, with a coverage document",
)
_pw = ("microsoft/playwright", "Apache-2.0", "study", "locator semantics, auto-wait and actionability rules")
_pw_mcp = (
    "microsoft/playwright-mcp",
    "Apache-2.0",
    "adapt",
    "accessibility snapshots with short element refs; MCP tool design",
)
_agent_desktop = (
    "vercel-labs/agent-desktop",
    "Apache-2.0",
    "depend",
    "the default desktop driver; usage and findings in `spikes/agent-desktop` (G-S01)",
)
_cua = (
    "trycua/cua, `libs/cua-driver`",
    "MIT",
    "study",
    "reference only (ADR-006 §11, not a runtime dependency): element tokens with screenshots, background actions",
)
_notte = (
    "nottelabs/notte",
    "SSPL-1.0",
    "study",
    "compact page perception for agents; source-available, never copy code",
)
_stagehand = (
    "browserbase/stagehand",
    "MIT",
    "study",
    "act / extract / observe primitives with deterministic action caching",
)
_midscene = ("web-infra-dev/midscene", "MIT", "study", "caching of AI-located elements; assertions after actions")
_browser_use = ("browser-use/browser-use", "MIT", "study", "agent exploration and DOM serialisation for models")
_workflow_use = (
    "browser-use/workflow-use",
    "AGPL-3.0",
    "study",
    "explore once, then replay deterministically; AGPL: ideas only, never copy code",
)
_pi = (
    "earendil-works/pi, `packages/coding-agent/examples/extensions`",
    "MIT",
    "adapt",
    "single-file extensions, hooks and permission gates",
)
_pi_durable = (
    "earendil-works/pi, `packages/durable`",
    "MIT",
    "study",
    "durable tasks, sleeps, signals, child tasks; evaluated in G-S02",
)
_pyjab = (
    "gaozhao1989/pyjab",
    "MIT from v1.6.0",
    "adapt",
    "WindowsAccessBridge DLL bindings and traversal; earlier versions are GPLv2, adapt only from v1.6.0",
)
_marathon = (
    "jalian-systems/marathonv5",
    "Apache-2.0",
    "adapt",
    "Java agent driver for Swing and JavaFX with a JSON wire protocol; component resolution and event-thread actions (inactive since 2022)",
)
_assertj_swing = (
    "assertj/assertj-swing",
    "Apache-2.0",
    "adapt",
    "Swing component finders, matchers and event-thread-safe actions",
)
_jab_explorer = (
    "google/access-bridge-explorer",
    "Apache-2.0",
    "study",
    "Java Access Bridge tree and actions on Windows, for the optional sidecar (archived)",
)
_adk = ("google/adk-python", "Apache-2.0", "study", "BaseAgent composition of deterministic flows and LLM agents")
_steel = ("steel-dev/steel-browser", "Apache-2.0", "depend", "browser sandbox pool with persistent sessions")
_pw_py = (
    "microsoft/playwright-python",
    "Apache-2.0",
    "study",
    "client generated from the protocol; driver bundled in platform wheels",
)
_temporal = ("temporalio/sdk-typescript", "MIT", "depend", "Temporal TypeScript SDK for the executor plugin")
_spike_journal = (
    "`spikes/journal` (G-S02, this repo)",
    "Apache-2.0",
    "adapt",
    "in-house journal and the ADR-004 crash test, which becomes the contract suite",
)
_healing = [_stagehand, _midscene, _browser_use, _workflow_use]

REFS = {
    "PH0-T05": [_spike_journal, _pi_durable],
    "PH0-T06": [_terminator, _platyn_ns, _pw],
    "PH0-T07": [("microsoft/playwright", "Apache-2.0", "depend", "the web driver")],
    "PH0-T08": [_agent_desktop, _cua],
    "PH0-T09": [_stagehand, _midscene],
    "PH0-T13": [_pw_mcp, _agent_desktop[:2] + ("study", "skeleton and drill snapshots, ref format"), _cua, _notte],
    "PH0-T14": [_pw_mcp],
    "PH0-T15": [_agent_desktop],
    "PH1-T01": [_pw_py],
    "PH1-T03": _healing,
    "PH1-T04": _healing,
    "PH1-T05": [_agent_desktop, _terminator],
    "PH1-T06": [_agent_desktop, _platyn_ns],
    "PH1-T07": [_cua],
    "PH1-T40": [_agent_desktop, _terminator],
    "PH1-T41": [_agent_desktop, _cua],
    "PH1-T09": [
        ("microsoft/playwright, trace viewer", "Apache-2.0", "study", "trace bundle format and time-travel viewer")
    ],
    "PH1-T10": [
        ("microsoft/playwright, trace viewer", "Apache-2.0", "study", "trace bundle format and time-travel viewer")
    ],
    "PH1-T18": [_pi],
    "PH2-T01": _healing,
    "PH2-T02": _healing,
    "PH2-T04": [
        (
            "mediar-ai/terminator, `crates/terminator-workflow-recorder`",
            "MIT",
            "adapt",
            "event capture for recording human actions",
        )
    ],
    "PH2-T05": [_marathon, _assertj_swing, _pyjab],
    "PH2-T10": [_marathon, _assertj_swing],
    "PH2-T11": [_marathon],
    "G-S07": [_marathon, _assertj_swing, _jab_explorer],
    "PH2-T07": [_platyn_xpath],
    "PH3-T01": [_pi_durable],
    "PH4-T01": [_temporal],
    "PH1-T14": [
        (
            "run-llama/liteparse",
            "Apache-2.0",
            "depend",
            "local parsing, positions, Markdown, screenshots, complexity check; OCRia-nano-1 models licensed separately",
        ),
        ("docling-project/docling", "MIT", "depend", "alternative provider for heavier layouts and tables"),
        ("Unstructured-IO/unstructured", "Apache-2.0", "depend", "alternative provider; broad file-type coverage"),
    ],
    "PH4-T02": [("docling-project/docling", "MIT", "depend", "document structure for document AI"), _adk],
    "PH4-T04": [_steel, ("trycua/cua", "MIT", "study", "macOS (Lume) and Docker/QEMU sandboxes")],
}
for _x in I:
    _x["refs"] = REFS.get(_x["key"], [])
