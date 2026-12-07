---
title: "ADR-006: Every RPA Component Is a Replaceable Service"
---

<Badge type="info" text="ADR-006" /> <Badge type="tip" text="Status: Accepted (2026-12-02)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Amends ADR-003 · Linked: CAP-09, CAP-10, CAP-22, CAP-24" />

# ADR-006: Every RPA Component Is a Replaceable Service; Two Kinds of Extension

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Taskwright's core stays small: a set of versioned service contracts plus the few parts that are genuinely ours (the step contract, lockfile and healing, the locator layer). Every other RPA component is a replaceable service whose default is an existing open-source project behind a thin adapter. The list of services is open: users, partners and the community can add new ones. Business-level *activities* are a second, much simpler kind of extension for automation builders.

## 1. Context

ADR-003 gave Taskwright one plugin contract, but its `provides` list is closed: a plugin can supply a driver, three fixed hooks, tools, a secret store, or (declared, not built) an executor. The locator engine, step journal, lockfile, healing, traces, model access and the MCP surface are fixed core packages. That makes drivers replaceable, but not the rest of the platform.

Projects that do this well:

- **DeepSeek Harness** (MIT): "everything is a plugin", including its own agent loop. Plugins provide named services on a shared context, communicate through typed events with explicit dispatch modes, and register everything as reversible effects (the Cordis framework, which DeepSeek *vendors* into its repository). Products are profiles assembled from bundles, patched by configuration; the `dsh-superagent` product is itself a bundle.
- **Pi** (MIT): a deliberately small scope with good defaults; everything else (including features many tools ship built in) comes from extensions and shareable packages.
- **Vercel Workflow SDK** (Apache-2.0): durable functions whose storage and queueing backend is a replaceable *World* (local on `node:sqlite`, Postgres, Vercel, Cloudflare, test and simulator worlds), with a public manifest of community Worlds.
- **Vercel durable-harness** (Apache-2.0): rebuilds nothing; thin adapters connect any agent harness to any World, two independent plug-in dimensions.

## 2. Decision

1. **Open service registry.** The kernel holds named services (`web`, `desktop`, `executor`, `secrets`, …). Each service is a versioned contract in `@taskwright/protocol` with a default implementation. A plugin may provide any existing service, replace the default, or **define a new service** with its own contract. The catalogue below is the starting set, not a closed list.
2. **Several providers where it makes sense.** Driver services allow several providers side by side (Playwright and Selenium in one installation), routed per target by `canHandle` (ADR-003). Singleton services (executor, secrets) take one provider per profile.
3. **Wrap before build.** A service's default is an existing permissive open-source project behind a thin adapter. We build an implementation only when no suitable one exists, and record why in the service's issue (reuse levels: `docs/architecture/reference-libraries.html`).
4. **Interception through typed events.** Hooks become events with an explicit dispatch mode (observe, or wrap the action with `next()`). `beforeAction`, `afterAction` and `onTargetNotFound` are the first three; services add their own.
5. **Composition by profiles and bundles.** A *bundle* is a versioned set of plugins, packs and configuration; a *profile* stacks bundles and the user's own overrides. Taskwright ships default profiles; partners and Centres of Excellence ship their own ("Taskwright for SAP finance").
6. **Keep the core small (the Pi path).** The service registry is a minimal extension of our own kernel (PH0-T04): named services, providing and replacing them, new service names, and observe-or-wrap events. No plugin framework is adopted, neither Cordis as a dependency nor a vendored copy (G-S05). Platform features come first (`AsyncDisposableStack`, `node:sqlite`). Any new third-party runtime dependency in a core package needs a recorded reason in its PR; a framework-level dependency needs an ADR.
7. **The plugin author's API stays the same.** `definePlugin` and the in-process and stdio hosts of ADR-003 remain; the registry adds a few calls to it.
8. **Distribution works like Pi packages.** One file is a plugin (`.taskwright/plugins/*.ts` or `*.py`, discovered automatically). Packs and plugins are ordinary packages installed from npm, PyPI or Git (`taskwright install npm:@acme/sap-pack@1.2.0`), pinned by version and checksum. Templates and a coding-agent skill let an agent write a plugin or pack on request.
9. **The executor is the in-house journal by default** (G-S06). The executor contract follows the Workflow SDK's World model, so a Workflow SDK, Temporal or DBOS executor can be a plugin.

## 3. Component Catalogue (starting set)

| Service | What the contract covers | Default (wrapped) | Alternatives | Build or wrap |
| --- | --- | --- | --- | --- |
| `web` | targets, snapshots, actions on browser pages | Playwright | Selenium (WebDriver BiDi), Puppeteer, remote browsers (Steel, Browserbase) | wrap |
| `desktop` | the same contract for native apps | agent-desktop | cua-driver, Terminator, pywinauto (stdio) | wrap; we own the adapter (section 6) |
| `legacy.*` | Java Swing, SAP GUI, terminal 3270 | first-party plugins adapting pyjab (v1.6.0+), SAP GUI Scripting | community plugins | adapt |
| `vision` | screenshots and visual grounding | native capture + external models | OmniParser, UI-TARS (out-of-process) | wrap |
| `documents` | parse PDFs, Office files and images into text, Markdown, tables and positions; page screenshots; a complexity check | LiteParse (local, fast; OCR via Tesseract) | Docling, Unstructured, Marker locally; LlamaParse, Azure Document Intelligence, AWS Textract in the cloud (only where the flow's model policy allows documents to leave the machine) | wrap |
| `locators` | chained locators, XPath, auto-wait | ours (PH0-T06), pushing down to Playwright's own locators on web | PlatynUI XPath engine | build (thin) |
| `lockfile`, `healers` | fingerprints; the healing ladder, one plugin per rung | ours (ADR-005) | community healing strategies | **build: our product** |
| `executor` | durable steps, waits, signals (ADR-004) | decided by G-S06: Workflow SDK World or our journal | Temporal, DBOS, Hatchet | wrap if G-S06 passes |
| `secrets` | resolve references at the driver | environment, OS keychain | HashiCorp Vault, 1Password, CyberArk, AWS | wrap |
| `llm` | model calls for AI steps and healing | Vercel AI SDK or `pi-ai` | any provider adapter, local models | wrap |
| `human` | approvals, corrections, live takeover | web inbox | Slack, Teams, email | build the inbox, wrap channels |
| `trace` | run events and trace bundles | OpenTelemetry exporters | any OTel backend | wrap |
| `mcp` | authoring and run-time MCP servers | official MCP TypeScript SDK | — | wrap |
| `recorder` | human actions to code | Playwright codegen, Terminator's recorder | — | adapt |
| `triggers`, `queues` | schedules, webhooks, work queues | from the executor where it offers them | Temporal schedules, cloud queues | wrap |

Our own activities (`ai.extract`, the PDF and Office helpers) use the `documents` service rather than a specific parser, so a profile can switch parsers without changing flows. Documents are untrusted input: parsers run with timeouts, and out-of-process where possible (Threat Model). Optional models shipped by parsers (for example LiteParse's OCRia-nano-1, Marker's models) are licensed separately from their code and need a licence review before they are enabled.

Cypress is not a candidate web driver: it is a test runner that runs inside the browser, not a library another program can drive.

## 4. Two Kinds of Extension

Most users come from UiPath, Automation Anywhere or Power Automate. What they call a "component" is usually an *activity* ("Read Excel range", "Post invoice in SAP"), not an engine service. Taskwright therefore has two kinds of extension with very different audiences:

|  | Activities (in packs) | Services (in plugins) |
| --- | --- | --- |
| **What** | Business-level steps with typed inputs and outputs: `excel.readRange`, `sap.postInvoice`, `outlook.sendMail` | Engine parts from the catalogue: a driver, an executor, a vault, a healing rung, a model provider, a new service |
| **Who writes them** | Automation builders, Centres of Excellence, often the coding agent from a description or a recording | Developers, vendors, the core team |
| **Who uses them** | Everyone, including no-code and low-code users, who install packs from the catalogue (`taskwright add @acme/sap-pack`) and pick activities | Mostly invisible: chosen through a profile |
| **Language** | TypeScript or Python | TypeScript in-process; Python or any language over stdio (ADR-003) |
| **Effort** | A typed function with a schema, a test and a lockfile; generated from a template or by the coding agent | Implement a contract and pass its conformance kit; drivers are a few methods, an executor is a substantial contract |
| **Quality gate** | The pack's own tests run in `taskwright test` | The service's conformance kit (Provider TCK, ADR-004 contract suite) |

**For no-code and low-code users** the path is: install packs, describe the automation to the coding agent (or record it), and review the result. Reviewing generated code is the gap: the generated visual view of flows (PH4-T06) is likely needed earlier than Phase 4 for this audience. That is an open question for the roadmap, not decided here.

## 5. Orchestration: Replace It, or Run Inside Another

| Pattern | How | Examples |
| --- | --- | --- |
| **Replace our executor** (inside a run) | An `executor` plugin runs every `ctx.step`; flow code does not change. It must pass the ADR-004 contract suite. | Temporal, Workflow SDK Worlds, DBOS, Hatchet |
| **Orchestrate from outside** (around whole runs) | A scheduler starts a Taskwright run as one task through the CLI, an operator or the API, and gets structured output and the trace link back. | Airflow, Dagster, Prefect, Kestra, cron, CI. These schedule runs; they are not step executors. |
| **Be a step of someone else's workflow** | A Taskwright flow is exposed as an activity or an MCP tool. | a Temporal activity, Google ADK or LangGraph tools through MCP |

## 6. What We Maintain

- **Core:** the service contracts and their versioning, the minimal service registry in the kernel, the step contract, lockfile and healing, the locator layer, the CLI and MCP surfaces, Python SDK packaging and the embedded Node (PH1-T23).
- **Official plugins:** thin adapters for the default of each service, each tested against its conformance kit in CI.
- **Desktop automation is the largest ongoing cost, and we accept it.** agent-desktop keeps the operating-system accessibility engines (UI Automation, AX, AT-SPI) upstream; we own the adapter, role and text normalisation, workarounds for difficult applications, fixture apps, the conformance kit and the first-party legacy plugins (Java, SAP). Fixes that belong upstream go upstream. If agent-desktop stalls, the same contract lets us switch to cua-driver or Terminator, or fork as a last resort.
- **Not maintained by us:** community plugins and packs. The registry shows whether each one passes its conformance kit.

## 7. How the Ecosystem Grows

- **Discovery:** plugins and packs are ordinary npm and PyPI packages with the keywords `taskwright-plugin` and `taskwright-pack`, indexed by a Git-backed registry manifest (like the Workflow SDK's Worlds manifest) that anyone can submit to.
- **Trust tiers:** *core* (this repository), *official* (maintained by the core team), *verified* (community, passing the conformance kit in CI), *community* (listed, unverified). Every plugin is pinned by version and checksum (Threat Model T4).
- **One file to start, a package to share:** a plugin begins as a single file in a project and becomes a package when someone wants to share it, the way Pi extensions grow into Pi packages. No framework concepts to learn first.
- **Agents write plugins:** the Taskwright skill for coding agents knows the plugin and pack contracts, so "add an activity that posts invoices to our ERP" produces a tested pack.
- **Getting started:** `taskwright new pack` and `taskwright new plugin` templates in both languages, a cookbook per service ("add a web driver", "add a vault"), and good-first-plugin issues.
- **Stability:** service contracts follow semantic versioning with a deprecation window; a plugin declares which contract versions it supports, and the kernel refuses incompatible ones with a clear message.
- **Distribution for organisations:** bundles and profiles let a partner or Centre of Excellence publish a curated Taskwright (drivers, packs, policies) that no-code users install as one thing.

## 8. Spike Evidence So Far

::: info G-S06: Vercel Workflow SDK as the executor (2026-12-02)
The G-S02 fixture ran on the Workflow SDK's local World in a plain Node process, through the unchanged crash test: **19 / 21**, identical in three runs, with **no side effect ever repeated**. The two failures are conservative pauses: when the process dies at the instant an unprotected step begins, the SDK has already recorded the attempt, so the run pauses although nothing happened. Costs: a compile step for flow code, an embedded HTTP flow route, and 39 MB / 62 packages of runtime, against none for the in-house journal (21 / 21).

**Outcome:** the in-house journal stays the Phase 0 default; the Workflow SDK becomes a candidate `executor` plugin and is reconsidered at PH3-T01. Details: `spikes/workflow-sdk/README.md`.
:::

::: info G-S05: service registry, decided without a spike (2026-12-02)
The maintainer chose the Pi path: a minimal core with low maintenance and maximum flexibility. Adopting Cordis was rejected without building prototypes, because the cost is already visible: DeepSeek Harness vendors 12 Cordis-related packages and keeps a log of over 25 local changes it re-applies on every sync, and Cordis v4 has shipped only as release candidates (its last stable release dates from 2024). Our kernel (PH0-T04) already provides in-process and stdio hosts, last-in-first-out disposal and a passing chaos test; the registry adds named services and observe-or-wrap events on top, in our own small amount of code.
:::

::: tip G-D02: the registry, built and proven (2026-12-02)
The kernel gained an open service registry (named, versioned services; contract ranges checked on lookup; an explicit `replaces` to take over a service, with the original restored on unload), observe-or-wrap events on every service call (`<service>.<method>`), and activities with input and output validated by the kernel. No new runtime dependency; the code is in `packages/core/src/service-registry.ts`, `event-bus.ts` and `activity-registry.ts`, the contracts in `packages/protocol/src/services.ts`.

- A community-style plugin defines a new `documents` service and a pack's `invoice.read` activity consumes it, loaded from config with only public contracts.
- A Python plugin (stdio, the standard-library helper `taskwright_plugin`) replaces it and is stopped on unload; the chaos test (SIGKILL and SIGTERM on the kernel process) leaves no Python process alive.
- An activity pack and a driver plugin are generated from `templates/` into `examples/`, with their tests passing; CI checks that the examples still match the templates.
- Mutation testing: taking over without `replaces`, reversing wrap order, keeping services after unload, and ignoring the contract range each made the tests fail.
- The ADR-004 conservative-pause amendment is decided (ADR-004 §9).
:::

## 9. Consequences

- More contracts to version and document; each needs a conformance kit.
- The plugin registry becomes a supply-chain surface: pinning, checksums and provenance are mandatory (Threat Model T4).
- We own the registry code. It must stay small; if needs outgrow it, a new ADR revisits the choice.
- Merged work is kept: `UiNode`, `DriverProvider` and the stdio protocol become service contracts; only the plugin host of PH0-T04 may be replaced.

## 10. Proof Required to Accept

- Through the kernel's registry, using only public contracts: a community-style plugin defines a **new** service and another plugin consumes it; a Python plugin provides an existing service over stdio; the PH0-T04 chaos test still passes.
- The ADR-004 "conservative pause" amendment proposed by G-S06 is decided.
- Done: G-S05 (Pi path, no Cordis) and G-S06 (in-house journal as default executor).
- One activity pack and one driver plugin are each built from a template using only public contracts, with their tests passing.
- **Status:** all of the above is met by G-D02 (section 8). Accepted by the maintainer on 2026-12-02 after reviewing that evidence.

## 11. Amendment: Thin Wraps, and Our Own Desktop Capabilities (maintainer decision, 2026-12-02)

::: tip Wrap means a thin, dependency-like adapter; desktop beyond agent-desktop is ours
**1. Thin wraps.** "Wrap" means using an upstream project almost as a plain dependency. The adapter maps it onto our contract and nothing more: no re-implemented features, no deep patching. That keeps version upgrades cheap.

- **When a wrap grows complex**, because it fights the upstream design or needs many workarounds, the PR must say so, and the maintainer decides: report it upstream, choose another dependency, or build that capability ourselves.
- **Example:** the Playwright adapter got thinner in PH1-T30, when element lookup was handed to Playwright's own locators.

**2. Which upstreams we depend on.** We depend only on projects that are well maintained and likely to stay so: Playwright, Vercel's agent-desktop, Zod, the official MCP SDK and Node's built-ins. Smaller or less active projects stay **references**: we study them, or adapt code from them with attribution, but they are not runtime dependencies. This applies to PlatynUI, pyjab, Terminator and cua-driver.

**3. What this changes in the catalogue (section 3).**

- **`legacy.*` (Java Swing, SAP GUI, terminal):** these become **first-party plugins we build**, using pyjab (v1.6.0+), PlatynUI and Terminator as references for design and edge cases. We don't depend on them.
- **`desktop`:** stays agent-desktop behind a thin adapter. Capabilities it lacks are built by us, in our adapter or as first-party plugins, after first being reported upstream.
- **cua-driver** remains a reference, not a planned fallback dependency. The fallback in section 6, if agent-desktop stalls, is a fork of agent-desktop or our own engine behind the same contract.

The driver capability matrix (one feature per row, with the reference project, our status and the owning ticket) tracks what remains to build.
:::

## 12. Amendment: Java Swing/AWT Through a Java Agent Inside the App (maintainer decision, 2026-12-07)

::: tip The Java driver is an agent Ottie loads into apps it launches; a Java Access Bridge sidecar is optional
**Decision.** `legacy.java` (PH2-T05) drives Swing and AWT apps with a small first-party Java agent loaded into the app's own JVM, instead of the Windows-only Java Access Bridge sidecar planned in section 11. Ottie launches the app with `-javaagent`, or sets `JAVA_TOOL_OPTIONS` for apps started by a native launcher. The agent connects out to Ottie on the loopback interface with a one-time token, and reads and acts through Swing's accessibility API on the event thread.

**Why we build it.** No maintained upstream drives Swing on every operating system, and agent-desktop has no Java Access Bridge support (its only Java issue, #838, is a Linux bug). Marathon (`jalian-systems/marathonv5`, Apache-2.0) proved the same approach but has been inactive since 2022, so it and AssertJ Swing are references, not dependencies.

**Evidence (G-S07, #210).** On ubuntu CI under Xvfb, all 20 checks passed on Temurin 8, 11, 17, 21 and 25: the tree with role, accessible name, `getName()`, class and bounds; fill, click, table and tree selection, expanding a tree node, a modal dialog, and a screenshot painted by the app. No OS input was used. A password field's text was never returned, and nothing was written to disk. `JAVA_TOOL_OPTIONS` injection into a jpackage launcher passed 17 of 17 checks. The per-run results were committed with the spike's findings in [#215](https://github.com/gurvinder-dhillon/ottie/pull/215); the spike folder itself is deleted when PH2-T10 lands.

**Consequences.**

- **Every OS, tested cheaply.** One agent covers Windows, macOS and Linux, and its tests run on ubuntu CI. Windows is confirmed in a single budgeted run during PH2-T05.
- **Only apps Ottie launches.** This is what AGENTS.md section 7 already requires. A Java Access Bridge sidecar, for apps Ottie cannot launch, becomes optional and later.
- **Java 8 or later.** The agent is compiled with `--release 8`, and Java 6 and 7 apps need a separate build if a user asks.
- **A runtime without `java.instrument` refuses to start with any agent.** A jlinked app runtime that leaves out the module fails at JVM startup, so Ottie must detect this and say how to fix it.
- **Our code runs inside the automated app.** Threat model T9 covers this.
:::

