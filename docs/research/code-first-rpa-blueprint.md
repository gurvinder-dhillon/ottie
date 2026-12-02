---
title: "Code-First RPA Blueprint"
---

## The short answer

::: info
### Recommendation

Build a new Apache-2.0 project rather than forking an existing RPA tool. Compose it from permissively licensed parts that already work: **Playwright** for the web, **Terminator** (MIT) or a similar accessibility-tree driver for the desktop, and a **durable-execution** engine for orchestration. The new part, and the reason to exist, is the layer none of them has: an SDK and authoring loop designed for coding agents, where an agent explores an app once, the result is compiled into plain, reviewable code, and AI is called again only when a step breaks.
:::

Three findings drive this:

- **The commercial leaders have all pivoted to "agentic automation"**, but they remain low-code, closed and expensive. UiPath, Automation Anywhere, Microsoft and Blue Prism all now pair deterministic robots with LLM agents, which validates the direction, but none is code-first or open.
- **The open source energy has moved to AI browser and computer-use projects** (Stagehand, browser-use, Skyvern, Cua, Terminator, Playwright MCP). They are excellent drivers but none is a complete RPA platform: no scheduling, queues, credentials vault, human-in-the-loop, or unified desktop+web+API model.
- **The classic open source RPA projects are not good foundations.** Robot Framework's RPA libraries are solid but keyword-driven, Robocorp has turned into Sema4.ai and refocused on agents, TagUI is a DSL from the pre-LLM era, and the existing OpenRPA is a Windows-only visual designer. The name "OpenRPA" is also already taken by that project, so we need a different name.

## Commercial leaders and what makes each stand out

Gartner's 2025 Magic Quadrant for RPA again named UiPath and Automation Anywhere as Leaders ([UiPath](https://www.nasdaq.com/press-release/uipath-recognized-leader-2025-gartnerr-magic-quadranttm-robotic-process-automation), [Automation Anywhere](https://www.aap.com.au/aapreleases/cision20250626ae19206)). The common thread in 2025 and 2026 is the same message from every vendor: agents reason, robots execute, and people approve.

| Product | Stands out for | Agentic direction (2025–26) | Lesson for us |
| --- | --- | --- | --- |
| **UiPath** | Deepest platform: Studio, Orchestrator, Document Understanding, Test Suite, huge activity library and community. Best-in-class selectors (fuzzy, anchor-based, computer-vision fallback). | **Maestro** orchestrates agents, robots and people. Coded agents via SDK with LangGraph, LlamaIndex and MCP. **ScreenPlay** builds UI automations from natural language. Guardrails, PII masking, audit trail ([FUSION 2025](https://uipath.com/blog/product-and-updates/fusion-2025-agentic-ai-biggest-product-announcements)). | Orchestration and governance are what enterprises actually pay for. Selector quality is the moat. |
| **Automation Anywhere** | Cloud-native control room, web-based bot builder, strong document processing and process discovery. | **Process Reasoning Engine**, an "AI brain" that plans across agents, automations and people, trained (by its claim) on hundreds of millions of process executions ([product page](https://www.automationanywhere.com/products/process-reasoning-engine), [TechTarget](https://www.techtarget.com/ai/news/366623893/Automation-Anywhere-adds-reasoning-to-agentic-AI-platform)). | Run telemetry is training data. Capture rich traces from day one. |
| **Microsoft Power Automate / Copilot Studio** | Distribution: bundled with Microsoft 365 and Windows, Power Automate Desktop free on Windows, 1,000+ connectors. | **Computer-using agents** choose between OpenAI's CUA and Claude Sonnet 4.5, run on hosted browsers, Windows 365 Cloud PCs or your own machines, with stored credentials that are never shown to the model and session replay for audit ([Microsoft, Feb 2026](https://microsoft.com/en-us/microsoft-copilot/blog/copilot-studio/computer-using-agents-now-deliver-more-secure-ui-automation-at-scale)). | Credentials must be injected below the model. Pluggable model choice is now table stakes. |
| **SS&C Blue Prism** | The "digital workforce" model favored by banks and regulated industries: strong central control, audit and change management. | **Blue Prism Next Gen**, a cloud-native hybrid platform, plus agentic features and the WorkHQ launch ([FinTech Global](https://fintech.global/2025/07/21/ssc-blue-prism-unveils-next-gen-automation-tools/), [AI News](https://www.artificialintelligence-news.com/news/ssc-blue-prism-on-the-journey-from-rpa-to-agentic-automation/)). | Regulated buyers need audit, approvals and versioned releases, not just scripts. |

What none of them offers is a code-first experience a developer or coding agent would choose. Their "code" options (UiPath coded workflows, AA's Python packages) sit inside proprietary designers, run times and licences priced per robot.

## Open source and AI-native landscape

Grouped by layer. The verdict column says how each fits a new tool: build on as a dependency, borrow ideas, caution, or avoid as a base.

### Classic open source RPA

| Project | What it is | Licence | Verdict |
| --- | --- | --- | --- |
| **Robot Framework + RPA Framework** | Keyword-driven automation with a large library set (browser, desktop, Excel, PDF, email). Mature, widely used in testing. The rpaframework repo is now maintained under Sema4.ai ([docs](https://docs.robotframework.org/docs/different_libraries/rpa), [PyPI](https://pypi.org/project/rpaframework-sema4ai/)). | Apache-2.0 | borrow ideas<br />Mine its libraries for Office/PDF/email helpers. The keyword DSL is worse for agents than plain Python. |
| **Robocorp → Sema4.ai Actions** | Robocorp pioneered "Python-first RPA" and is now Sema4.ai. Its Action Server turns decorated Python functions into MCP and OpenAI tools ([GitHub](https://github.com/sema4ai/actions)). | Apache-2.0 | borrow ideas<br />The `@action` → MCP pattern is exactly right. Small community now. |
| **TagUI** | Natural-language-ish DSL for web and desktop RPA from AI Singapore ([README](https://cdn.jsdelivr.net/gh/aisingapore/tagui@master/README.md)). | Apache-2.0 | avoid<br />Pre-LLM design; the DSL problem is now solved better by agents writing real code. |
| **OpenRPA / OpenFlow (OpenIAP)** | C#/.NET visual RPA designer for Windows with an orchestrator. Open-core, with OpenCore under MPL-2.0 ([GitHub](https://github.com/open-rpa/openrpa), [licensing](https://docs.openiap.io/docs/architecture/Licensing%20&%20Support.html)). | MPL-2.0 | avoid<br />Visual-first, Windows-only, and the name clash means we should pick a new name. |

### AI-native browser automation

| Project | What it is | Licence | Verdict |
| --- | --- | --- | --- |
| **Playwright + Playwright MCP** | The de facto web automation engine. Its MCP server gives agents structured accessibility snapshots instead of screenshots ([MCP docs](https://playwright.dev/mcp/introduction), [snapshots](https://playwright.dev/mcp/snapshots)). | Apache-2.0 | build on<br />Web driver foundation. |
| **Stagehand** (Browserbase) | Adds `act`, `extract`, `observe` on top of Playwright-style code. v3 (Oct 2025) added action caching so an AI run becomes a deterministic script ([changelog](https://www.browserbase.com/changelog/stagehand-v3)). v4 removed the autonomous `agent()` in favour of "code mode", where a coding assistant writes the script ([migration](https://docs.stagehand.dev/v4/migrations/v3)). | MIT | borrow ideas<br />The clearest signal in the market: code you can run beats agents improvising at run time. |
| **browser-use** | Popular Python agent framework. The agent writes Python in a REPL driving Chrome over raw CDP, with any LLM; secrets handling and domain restrictions built in ([README](https://raw.githubusercontent.com/browser-use/browser-use/HEAD/README.md)). | MIT | borrow ideas<br />Good exploration agent; not a production runtime. |
| **Skyvern** | Vision-LLM browser agent with a no-code workflow builder (loops, extraction, validation, email, HTTP). About 23k stars ([GitHub](https://github.com/Skyvern-AI/Skyvern)). | AGPL-3.0 | caution<br />AGPL blocks embedding in a permissive project. Study the workflow blocks. |
| **workflow-use** (browser-use) | Record a flow once, replay it as a deterministic workflow with variables, and fall back to the browser-use agent when a step fails. Self-healing is on its roadmap, not shipped; the README says it is in very early development ([README](https://cdn.jsdelivr.net/gh/browser-use/workflow-use@main/README.md)). | check repo | borrow ideas<br />Same "record, then run without AI" bet as ours. Too early to depend on. |
| **Midscene.js** (ByteDance web-infra) | Vision-driven automation and testing for web, Android, iOS and (via community packages) desktop, with `aiAct`, `aiQuery`, `aiAssert` and visual replay reports. About 14.8k stars ([GitHub](https://github.com/web-infra-dev/midscene)). | MIT | borrow ideas<br />Its natural-language assertions and replay reports are worth copying. Mobile is a later driver option. |
| **Magnitude** | Vision-first browser agent: a grounded model returns pixel coordinates, which copes with canvas and drag-and-drop. Deterministic caching is listed as in progress ([README](https://raw.githubusercontent.com/magnitudedev/browser-agent/main/README.md)). | Apache-2.0 | borrow ideas<br />Reference for the vision fallback rung. |
| **agent-browser** (Vercel Labs) | Rust CLI for coding agents: `snapshot` returns the page as a compact tree with refs like `@e1`, then `click @e1`. Refs are valid only until the page changes ([README](https://cdn.jsdelivr.net/gh/vercel-labs/agent-browser@main/README.md)). | Apache-2.0 | borrow ideas<br />The ref format is a good model for our authoring snapshots on web and desktop. |
| **Steel Browser** | Self-hostable browser sandbox API: persistent sessions (cookies, local storage), live view and replay, proxy management, Playwright/Puppeteer over CDP. In public beta ([README](https://cdn.jsdelivr.net/gh/steel-dev/steel-browser@main/README.md)). | Apache-2.0 | build on<br />Candidate for the browser pool and live view, behind our driver interface. |

### Desktop and computer-use

| Project | What it is | Licence | Verdict |
| --- | --- | --- | --- |
| **Terminator** (Mediar AI) | "Playwright for the desktop": drives apps through accessibility APIs (UIA on Windows, AX on macOS) with TS, Python and Rust SDKs, an MCP server, and vision fallback. Windows stable, macOS in progress ([site](https://terminator-website.vercel.app), [crate](https://docs.rs/crate/terminator-rs/latest/source/README.md)). | MIT | build on<br />Best candidate for the desktop driver; contribute upstream or fork if needed. |
| **Cua** (trycua) | Infrastructure to give agents computers: sandboxes and local VMs (Lume on Apple Silicon), background desktop driver, SDK in Python/TS/Rust, benchmarks. About 31.7k stars ([GitHub](https://github.com/trycua/cua)). | MIT (some parts FSL / AGPL) | build on<br />Use for sandboxed execution of runs and agent exploration. Check per-component licences. |
| **Microsoft UFO²** | Research "Desktop AgentOS" for Windows that blends UIA control trees with vision and native APIs ([paper](https://arxiv.org/html/2504.14603v2), [docs](https://microsoft.github.io/UFO/ufo2/overview)). | MIT | borrow ideas<br />Its hybrid "API first, UI second" action model is the right one. |
| **pywinauto, python-uiautomation** | Long-standing Python Windows GUI libraries ([pywinauto](https://pypi.python.org/pypi/pywinauto)). | BSD / Apache | borrow ideas<br />Useful fallbacks for legacy Win32 apps. |
| **Open-weights grounding models** | **UI-TARS-1.5-7B** (ByteDance, [Apache-2.0](https://huggingface.co/ByteDance-Seed/UI-TARS-1.5-7B)) locates and acts on GUI elements from screenshots. **OmniParser v2** (Microsoft) turns screenshots into labelled boxes, but licences differ per folder: `icon_detect` is AGPL-3.0, while `icon_detect_v3` and `icon_caption` are MIT ([model card](https://huggingface.co/microsoft/OmniParser-v2.0)). | Apache / MIT / AGPL | build on<br />Self-hosted vision fallback that keeps screenshots inside the customer's network. Use only the MIT OmniParser weights. |
| **Bytebot** | Self-hosted AI desktop agent in a containerized Ubuntu desktop. Archived by its owner on 7 March 2026 and now read-only ([GitHub](https://github.com/bytebot-ai/bytebot)). | Apache-2.0 | avoid<br />Unmaintained. The "Docker + Xvfb + noVNC desktop" pattern is still useful and easy to rebuild. |
| **BotCity** | Code-first Python/Java RPA framework with computer-vision desktop automation; the open core is small (the Java core repo has about 60 stars) and the Maestro orchestrator is a commercial product ([GitHub](https://github.com/botcity-dev/botcity-framework-core)). | Apache-2.0 | borrow ideas<br />Proof that a code-first RPA company can sell to enterprises; not a base. |
| **Frontier computer-use models** | Claude computer use, OpenAI CUA and others have improved fast on OSWorld, but agents still take far more steps than humans to finish tasks ([OSWorld-Human](https://arxiv.org/html/2506.16042v1), [Epoch AI](https://epoch.ai/publications/what-does-osworld-tell-us-about-ais-ability-to-use-computers)). | API | build on<br />Use as a pluggable fallback and an exploration tool, not the default execution path. |

### Orchestration and workflow engines

| Project | What it is | Licence | Verdict |
| --- | --- | --- | --- |
| **Temporal** | Durable execution: code-defined workflows that survive crashes, with retries, timers and signals. | MIT | build on<br />Optional "enterprise scale" backend. |
| **DBOS, Hatchet** | Lighter durable execution on Postgres: decorators on ordinary functions, no separate cluster. Hatchet has about 8.2k stars ([GitHub](https://github.com/hatchet-dev/hatchet)); DBOS Transact is a library with no extra infrastructure ([GitHub](https://github.com/dbos-inc/dbos-transact)). | MIT | build on<br />Good default backend; one Postgres is all a small team needs. |
| **E2B** | Firecracker microVM sandboxes. A running sandbox can be forked with its full filesystem and memory, up to 20 forks per call ([docs](https://docs.e2b.dev/sandbox/fork)). | Apache-2.0 | build on<br />Optional backend for "set up once, fork many" Linux workers. |
| **Windmill** | Code-first scripts and flows platform with scheduling, UI generation and workers. Strongest existing "code-first automation" product ([comparison](https://www.windmill.dev/docs/compared_to/peers)). | AGPL-3.0 core | caution<br />Great inspiration for the control-plane UX; AGPL limits reuse. |
| **n8n** | Visual workflow automation with a big connector library and AI agent nodes. | Sustainable Use (fair-code) | avoid<br />Not OSI open source; restricts commercial embedding ([licence](https://docs.n8n.io/n8n-community-license/sustainable-use-license)). |

## Patterns worth stealing

#### Explore with AI, run as code

An agent works out the steps once; the result is cached or compiled into a deterministic script. Inference only happens again when something changes.

#### Accessibility trees over pixels

Structured UI trees are cheaper, faster and more reliable than screenshots. Vision is the fallback for canvas, Citrix and legacy apps.

#### Secrets below the model

Credentials are injected by the driver at the moment of typing. The model only ever sees a placeholder.

#### Every automation is a tool

A decorator turns a function into an MCP tool, so any agent can call a finished automation.

#### Agents, robots, people

Long processes mix deterministic steps, LLM judgement and human approvals, so the orchestrator needs all three as first-class steps.

#### Durable execution

A run that fails at step 40 of 50 resumes at step 40, not step 1. This matters more for RPA than almost anywhere else.

## Build on, or fork?

No single project is a good fork. The ones closest in spirit are either the wrong shape (OpenRPA is a visual Windows designer; Robot Framework is keyword-driven) or carry licences that block a permissive project (Skyvern and Windmill are AGPL, n8n is fair-code). The better move is composition:

| Layer | Use | Why |
| --- | --- | --- |
| Web driver | Playwright (Apache-2.0) | Mature, multi-browser, cross-language, already what coding agents know best. |
| Desktop driver | Terminator (MIT), wrapped behind our own driver interface; pywinauto as legacy fallback | Same mental model as Playwright on the desktop; Rust core with Python and TS bindings. |
| Browser pool | Steel Browser (Apache-2.0) or a plain Playwright/CDP pool | Persistent sessions, live view for takeover, proxies. |
| Sandboxes | Cua / Lume (MIT parts), Docker desktops with noVNC, E2B for forkable Linux VMs, Windows 365 or own VMs | Isolated machines for agent exploration and unattended runs. |
| Vision fallback | UI-TARS-1.5 (Apache-2.0) and OmniParser v2 MIT weights, self-hosted; frontier computer-use APIs as a pluggable option | Private, cheap grounding for screens with no accessibility data. |
| Durable execution | Built-in Postgres engine (DBOS-style), Temporal adapter for large deployments | Zero-infrastructure default with a path to scale. |
| Agent loop | Model-agnostic (Claude, OpenAI, Gemini, local) through MCP and a thin provider layer | Buyers insist on model choice; Microsoft already offers it. |
| Ideas only | Stagehand caching and code mode, Skyvern workflow blocks, Windmill control-plane UX, Robot Framework libraries | Re-implement the concepts, not the code, where licences or architecture don't fit. |

## The vision

A working name is needed because "OpenRPA" is taken. This report uses **Tessera** as a placeholder: many small, exact pieces that make a picture.

**One-line pitch:** describe a process in plain words, a coding agent turns it into a tested, versioned automation in ordinary Python or TypeScript, and a durable runtime runs it on web, desktop and APIs, healing itself when screens change and asking a person when it is unsure.

### Design principles

- **Code is the source of truth.** Automations are plain Python or TypeScript files in git, reviewed in pull requests. Any visual view is generated from code, never the other way round.
- **Deterministic by default, AI by exception.** AI is used for authoring, for healing a broken step, and for judgement steps that genuinely need it. A healthy run makes zero LLM calls.
- **APIs before UIs.** If an app has an API, use it. UI automation is the fallback, not the identity.
- **Agent-legible everything.** Every error, trace, selector and screen snapshot is designed to be read by a model as well as a person: structured, compact, linked.
- **Local first, cloud optional.** `pip install`, run on a laptop, then scale to a fleet without changing code.
- **Permissive licence.** Apache-2.0 for everything in the core so companies can embed it.

## Architecture

Authoring

Coding agents via Authoring MCPRecorder → codeCLI and VS Code extensionNatural-language spec

writes ↓

SDK (Python and TypeScript)

@flow / @stepTyped targets and locatorsai.extract / ai.decidehuman.approvesecrets refsfixtures and tests

runs on ↓

Runtime

Durable executor (checkpoint per step)Healing enginePolicy and guardrailsSecret injectorTrace recorder

drives ↓

Drivers

Web: Playwright / CDPDesktop: UIA, AX, AT-SPIAPI: OpenAPI, GraphQL, SOAPDocs: PDF, Excel, OCRTerminal and SAP GUIVision / computer-use fallback

Control plane

- Scheduler, triggers, webhooks
- Work queues and SLAs
- Machine pool and sandboxes
- Human task inbox
- Vault (built-in, HashiCorp, Azure, AWS)
- Versioned package registry
- Run replay and OpenTelemetry
- Run-time MCP server: flows as tools
- RBAC, audit log, approvals

The SDK, runtime and drivers ship as one library that runs locally with no server. The control plane is a separate, optional service (single binary plus Postgres) for teams that need scheduling, fleets and governance.

## SDK and DSL

No new language. Agents are already fluent in Python and TypeScript, and a custom DSL throws that away. The "DSL" is a small set of decorators and typed objects, so an automation reads like a normal program and is easy for a model to generate and for a person to review.

```
from tessera import flow, step, web, desktop, api, ai, human, secrets
from pydantic import BaseModel

class Invoice(BaseModel):
    number: str
    vendor: str
    total: float

@flow(schedule="0 7 * * MON-FRI", queue="ap-invoices", retries=3)
async def post_invoices(inbox: str = "ap@acme.com"):
    for mail in await api.outlook.unread(inbox, has_attachment=True):
        inv = await extract_invoice(mail.attachments[0])
        if inv.total > 10_000:
            await human.approve(f"Post invoice {inv.number} for ${inv.total:,.2f}?", data=inv)
        await enter_in_erp(inv)

@step(cache=True)                      # AI step, result cached per document hash
async def extract_invoice(pdf) -> Invoice:
    return await ai.extract(pdf, schema=Invoice)

@step(checkpoint=True)
async def enter_in_erp(inv: Invoice):
    app = await desktop.launch("C:/Program Files/LegacyERP/erp.exe")
    await app.login(user=secrets.ref("erp/user"), password=secrets.ref("erp/password"))
    form = app.window("New Invoice")
    await form.field("Invoice number").fill(inv.number)   # label-based, resilient
    await form.field("Vendor").select(inv.vendor)
    await form.field("Amount").fill(f"{inv.total:.2f}")
    await form.button("Save").click()
    await form.expect_text("Saved")
```

Key ideas in that snippet:

- **Semantic targets** (`field("Vendor")`, `button("Save")`) resolve through the accessibility tree, the same way on web and desktop.
- **AI steps are explicit** (`ai.extract`, `ai.decide`, `ai.classify`), typed by schema, cached, and budgeted. Nothing else calls a model.
- **Human steps are first class.** `human.approve` pauses the durable run, posts to the task inbox (or Slack, Teams, email) and resumes when answered, even days later.
- **Secrets are references.** The value is fetched from the vault and typed by the driver; it never appears in code, logs, traces or model context.

The TypeScript SDK mirrors the same objects so web-heavy teams can stay in one language.

## Selectors and self-healing

Every UI target is stored as a **fingerprint**, not one selector: accessible role and name, label, nearby anchor text, structural path, element attributes, a small visual crop, and its position relative to siblings. The code keeps a readable locator; the fingerprints live in a version-controlled **lockfile** (`tessera.lock`, in the spirit of `package-lock.json` and Stagehand's action cache) that the runtime updates and git tracks.

Every UI step can also declare a **post-condition** (`expect_text("Saved")`, or a natural-language check like Midscene's `aiAssert`). A healed step only counts as healed when its post-condition passes, which stops a confident model from clicking the wrong thing and carrying on.

When a step can't find its target, the runtime climbs a ladder, cheapest first:

1. Alternate strategiesTry the other parts of the fingerprint (label, anchor, attributes) and score candidates. No AI · milliseconds
2. Structural diffCompare the current accessibility tree to the last good snapshot and map the moved or renamed element. No AI · milliseconds
3. Small-model matchAsk a small or local model to pick the element from a compact tree given the step's intent. Cheap AI · under a second
4. Self-hosted vision groundingFor canvas, Citrix or apps with no accessibility data, run an open-weights grounding model (UI-TARS, OmniParser MIT weights) on the worker. Screenshots never leave the customer's network. Local AI · about a second
5. Frontier computer-useIf local grounding fails, call a frontier computer-use model with a cropped, PII-redacted screenshot and a per-run budget. Expensive AI · seconds
6. Ask a personPause the run, show the screen and the intended action in the task inbox, let them take over the live session if needed, and learn from the answer. Human · minutes

A heal never silently rewrites production. The run continues with the healed target (if policy allows), and the runtime opens a **healing pull request** that updates the fingerprint or the code, with before and after snapshots, so the change is reviewed like any other.

### Recording to code

The recorder captures clicks, typing and navigation across browser and desktop, plus the accessibility tree and screenshot at each step. It then hands the raw trace to a coding agent, which produces idiomatic code: named steps, extracted variables, loops instead of repeated clicks, secrets swapped for references, and assertions added. The person reviews a diff, not a 300-line recording. A "narrate while you record" mode lets the user explain intent out loud, which becomes docstrings and helps healing later.

### Network-to-API promotion

While recording or exploring a web app, the recorder also captures the network traffic (XHR, fetch, GraphQL). The coding agent can then propose replacing a chain of UI steps with the underlying HTTP call, reusing the browser's logged-in session. This applies the "APIs before UIs" principle to apps with no public API. It is opt-in per step and always reviewed, because private endpoints change without notice, may carry CSRF or signing tokens, and calling them directly can breach an app's terms of use. A promoted step keeps its UI version as a fallback.

## Platform features

### MCP integration, in both directions

#### Authoring MCP server

Tools a coding agent (Claude Code, Cursor, Codex) uses to build a flow: `snapshot` the current screen as a compact tree with short refs (like agent-browser's `@e1`, for web and desktop alike), `try_step` on a live sandboxed session, `record`, `run_test`, `explain_failure`, `open_trace`. The agent iterates against the real app, then writes the file.

#### Run-time MCP server

Every deployed flow is exposed as a typed MCP tool with its input schema, permissions and approval rules, so any assistant can safely say "post these invoices" and the platform does it deterministically.

**Closed-loop maintenance with `tessera fix <run-id>`.** One command (also an MCP tool) pulls a failed production run's trace, rebuilds the failing screen from its recorded snapshot in a sandbox, lets the coding agent patch the code or lockfile, re-runs the step against the snapshot, and opens a pull request. This is where code-first pays off most: a broken bot becomes an ordinary bug fix.

### Human-in-the-loop and live takeover

- **Approval forms generated from types.** `human.approve` and `human.input` render a form from the Pydantic or Zod schema (as Windmill does from function signatures), delivered in the web inbox, Slack, Teams or email.
- **Live takeover.** When a bot hits a 2FA prompt, CAPTCHA or an unexpected dialog, an operator opens the live session in their browser (noVNC for desktops, CDP screencast or Steel's live view for browsers), fixes it, and clicks Resume. The durable run continues on the next line of code.
- Every takeover is recorded in the run trace and audit log, including who acted and for how long.

### Orchestration and scheduling

- Cron, interval, webhook, email, file-drop and queue triggers; calendars with holidays and business hours.
- Work queues with schema-validated items, **idempotency keys** (so the same invoice is never posted twice after a retry), priorities, SLA timers, dead-letter queues, per-item retry and bulk replay.
- Machine pools: attended (on the user's PC), unattended (VMs, Cloud PCs), and ephemeral sandboxes, with locks for apps that only allow one session.
- Durable execution: each step checkpoints, so a crash or reboot resumes in place.
- **Set up once, fork many.** For Linux and browser workers, a slow setup (launch an ERP client, sign in through SSO) can be done once and the warm state cloned to many parallel workers: browser storage state for web, E2B-style memory forks for whole VMs. Caveat: many apps limit concurrent sessions per user or bind tokens to one device, so forking is per-app opt-in, and Windows desktops will mostly still need one sign-in per worker.
- **Single-command dev mode.** `tessera dev` starts the runtime, a local control plane on embedded SQLite and the trace viewer in one process, so trying the tool needs no Docker or Postgres.

### Observability

- OpenTelemetry traces for every run, step, driver action and AI call, exportable to Grafana, Datadog or Honeycomb.
- **Run replay**: a timeline with the screenshot, accessibility snapshot, inputs and outputs at every step, in the style of Playwright's trace viewer, for both web and desktop.
- Cost and reliability dashboards: LLM spend per flow, heal rate, flaky targets, queue backlog.
- Traces are stored in a format an agent can read, so "why did last night's run fail?" is answerable by asking Claude.

### Credentials and security

- Built-in encrypted vault plus adapters for HashiCorp Vault, Azure Key Vault, AWS Secrets Manager and 1Password.
- **Session and identity vault.** Besides passwords, it stores long-lived signed-in browser profiles (cookies, local storage), TOTP seeds for generating 2FA codes, and SSO refresh steps. Keeping sessions alive is one of the biggest day-to-day pains in browser automation.
- Secrets injected at the driver layer and masked in screenshots, logs and traces; never sent to a model.
- **PII redaction before any model call.** Fields marked sensitive (by policy, by input type, or by a detector) are blurred in screenshots and removed from accessibility trees before anything is sent to an external model.
- Per-flow policies: allowed domains and apps, allowed actions, spending caps, which steps require approval.
- Prompt-injection defence for AI steps that read untrusted pages or documents: AI output can choose among declared options but cannot invent new actions.
- RBAC, signed packages, full audit log for regulated users.

### Testing

- `tessera test` runs flows against **recorded app snapshots** (DOM and accessibility trees), so most tests run in CI without the real app.
- Mock drivers and fixtures for APIs and documents; contract tests that warn when a live screen has drifted from its snapshot.
- A nightly "canary" run against real apps detects UI changes before the production run does, and triggers healing pull requests early.
- An evaluation harness for AI steps (extraction accuracy, decision agreement) so model upgrades are measured, not guessed.

### Ecosystem

- A package registry of reusable connectors and app modules (SAP GUI, Salesforce, Workday, Excel, Outlook), each a normal Python or npm package.
- Generated low-code view of each flow for business users to read and change parameters, without leaving code as the source of truth.
- A "process to automation" path: upload a screen recording or SOP document, and the agent drafts the flow.

## Phased roadmap

Durations assume a core team of three to five engineers using coding agents heavily.

**Phase 0**Weeks 0–6

- Pick the name, licence (Apache-2.0), governance and repo layout.
- Python SDK skeleton: `@flow`, `@step`, web driver on Playwright, local durable executor on SQLite/Postgres, `tessera dev`.
- Authoring MCP server with `snapshot`, `try_step` and `run`.

Exit: Claude Code can build and run a working web automation end to end from a one-paragraph prompt.

**Phase 1**Months 2–4

- Desktop driver on Terminator for Windows; API driver from OpenAPI specs; Excel, PDF and email helpers.
- Lockfile fingerprints, post-conditions and healing rungs 1–3.
- Trace recorder and run replay viewer; secrets references with built-in vault.
- Test runner with recorded snapshots; first version of `tessera fix <run-id>`.

Exit: first public alpha, 10 reference automations (invoice entry, report download, onboarding) with tests.

**Phase 2**Months 4–8

- Control plane: scheduler, triggers, queues with idempotency keys, machine pool, human task inbox with live takeover, RBAC.
- Session and identity vault; PII redaction before model calls.
- Run-time MCP server exposing flows as tools.
- Recorder to code; healing pull requests; self-hosted and frontier vision fallback (rungs 4–5) and human healing (rung 6).
- TypeScript SDK; macOS desktop driver.

Exit: a team can run production automations unattended on a fleet, with audit and approvals.

**Phase 3**Months 8–14

- Temporal backend for scale; Linux desktop (AT-SPI); SAP GUI, Citrix and terminal drivers.
- Network-to-API promotion; "set up once, fork many" workers on E2B-style sandboxes.
- Package registry and connector marketplace; generated low-code view.
- Process mining from traces; "SOP or video to automation".
- Hosted cloud offering as the sustainability model, with the core staying open.

Exit: a credible open alternative for teams leaving UiPath or Power Automate.

## Recommendation

::: info
### What to do next

- **Build new, compose existing parts.** Start a fresh Apache-2.0 project on Playwright, Terminator and a Postgres durable executor. Don't fork OpenRPA, Robot Framework, Skyvern or n8n.
- **Own the agent-authoring loop.** That is the gap. Make the authoring MCP server and the "explore with AI, compile to code, heal by pull request" cycle the headline feature.
- **Python first, TypeScript second.** Python is where RPA, documents and data work already live, and where agents are strongest; add TypeScript once the model is stable.
- **Pick a new name** before anything is published, since "OpenRPA" belongs to an existing project.
- **First milestone:** a six-week spike that proves a coding agent can build, test and re-run a web plus Windows desktop automation from a short prompt, with zero LLM calls on the second run.
:::

The biggest risks are desktop driver reliability (accessibility support varies widely across legacy apps), keeping the healing system trustworthy, and sustaining a project of this breadth. Phasing desktop after web, routing every heal through review, and planning a hosted offering early address each of those in turn.

## Second-opinion review

Gurvinder compared this report with a blueprint from another agent (working name "OpenBot"). The two agree on the core: build new under a permissive licence, compose Playwright, Terminator and durable execution, let coding agents author plain code, run deterministically, and heal through reviewed pull requests. That blueprint went further on day-to-day operations. Each of its ideas was checked against current sources before being added here.

### Added in version 2

| Idea | Why it holds up | Where |
| --- | --- | --- |
| Live takeover for 2FA and CAPTCHA | Real bots stall on these daily; the pieces exist (noVNC, CDP screencast, Steel live view). | [Platform](#platform) |
| Session and identity vault, TOTP | Keeping sessions alive is a top operational pain; Copilot Studio also stores reusable logins. | [Platform](#platform) |
| PII redaction before model calls | Required for regulated buyers as soon as any screenshot goes to an external model. | [Platform](#platform) |
| Idempotency keys, bulk replay | Retries without them double-post transactions. | [Platform](#platform) |
| Post-condition checks on healed steps | Stops wrong-but-confident AI actions. | [Healing](#selectors) |
| Lockfile for selectors | Same as our fingerprint file, with a clearer name and git workflow. | [Healing](#selectors) |
| Self-hosted grounding (UI-TARS, OmniParser) | Verified open weights; keeps screens private and cuts cost. OmniParser's default detector is AGPL, so only its MIT weights are recommended. | [Healing](#selectors) |
| Network-to-API promotion | Fits "APIs before UIs"; added as opt-in with terms-of-use and fragility caveats. | [Recording](#selectors) |
| `fix <run-id>` loop | The clearest pay-off of code-first plus structured traces. | [MCP](#platform) |
| Single-command dev mode | Lowers the barrier to try it; matches our local-first principle. | [Orchestration](#platform) |
| Set up once, fork many | E2B documents memory forks of running sandboxes. Added with a caveat on per-user session limits. | [Orchestration](#platform) |
| Steel, Midscene, Magnitude, workflow-use, agent-browser, E2B | Real, active, licences checked; added to the landscape with their actual maturity. | [Landscape](#opensource) |

### Rejected or corrected

- **The name "OpenBot" is taken twice.** Intel's OpenBot (smartphone robots) is well known, and CopilotKit's [OpenBot](https://sourceforge.net/projects/copilotkit-openbot.mirror/) is an active MIT project for AI coworkers with their own computers and browsers, which is very close to our space. We should not use it.
- **Bytebot as a foundation.** The repository was archived on 7 March 2026.
- **"OmniParser is MIT".** Only partly true: the default `icon_detect` weights are AGPL-3.0.
- **workflow-use "compiles agent runs into deterministic workflows" with self-healing.** Replay works, but self-healing is unchecked on its roadmap and the project calls itself very early.
- **Unsourced numbers.** "$50k–$500k+ per year" licence costs, "10x–50x faster", "100x faster than UI" and "20–60 s per agent task" had no sources and are left out. The direction is right (deterministic steps are much faster and cheaper than agent steps), but we should measure our own numbers in the phase 0 spike.
- **A Rust or Go core daemon shared over gRPC by both SDKs from day one.** Deferred. It is a reasonable long-term shape, but it slows the first release; start with an in-process Python runtime and extract a daemon once the TypeScript SDK arrives.
- **Terminator on Linux (AT-SPI).** Its site lists Windows as stable, macOS in development and Linux further out, so Linux desktop stays in phase 3.

## Sources

- [UiPath named a Leader in 2025 Gartner MQ for RPA](https://www.nasdaq.com/press-release/uipath-recognized-leader-2025-gartnerr-magic-quadranttm-robotic-process-automation)
- [Automation Anywhere named a Leader in 2025 Gartner MQ for RPA](https://www.aap.com.au/aapreleases/cision20250626ae19206)
- [UiPath FUSION 2025 product announcements](https://uipath.com/blog/product-and-updates/fusion-2025-agentic-ai-biggest-product-announcements)
- [UiPath launches platform for agentic automation (April 2025)](https://www.uipath.com/newsroom/uipath-launches-first-enterprise-grade-platform-for-agentic-automation)
- [Automation Anywhere Process Reasoning Engine](https://www.automationanywhere.com/products/process-reasoning-engine)
- [TechTarget: Automation Anywhere adds reasoning to agentic AI platform](https://www.techtarget.com/ai/news/366623893/Automation-Anywhere-adds-reasoning-to-agentic-AI-platform)
- [Microsoft: computer-using agents in Copilot Studio](https://microsoft.com/en-us/microsoft-copilot/blog/copilot-studio/computer-using-agents-now-deliver-more-secure-ui-automation-at-scale)
- [Microsoft Learn: computer use in Copilot Studio](https://learn.microsoft.com/microsoft-copilot-studio/computer-use)
- [SS&C Blue Prism unveils Next Gen](https://fintech.global/2025/07/21/ssc-blue-prism-unveils-next-gen-automation-tools/)
- [SS&C Blue Prism on the journey from RPA to agentic automation](https://www.artificialintelligence-news.com/news/ssc-blue-prism-on-the-journey-from-rpa-to-agentic-automation/)
- [Robot Framework RPA libraries](https://docs.robotframework.org/docs/different_libraries/rpa)
- [Sema4.ai Actions (formerly Robocorp Action Server)](https://github.com/sema4ai/actions)
- [TagUI README](https://cdn.jsdelivr.net/gh/aisingapore/tagui@master/README.md)
- [OpenRPA on GitHub](https://github.com/open-rpa/openrpa) and [OpenIAP licensing](https://docs.openiap.io/docs/architecture/Licensing%20&%20Support.html)
- [Playwright MCP](https://playwright.dev/mcp/introduction) and [accessibility snapshots](https://playwright.dev/mcp/snapshots)
- [Stagehand v3 changelog](https://www.browserbase.com/changelog/stagehand-v3) and [v3 to v4 migration](https://docs.stagehand.dev/v4/migrations/v3)
- [browser-use README](https://raw.githubusercontent.com/browser-use/browser-use/HEAD/README.md)
- [Skyvern on GitHub](https://github.com/Skyvern-AI/Skyvern)
- [Terminator by Mediar AI](https://terminator-website.vercel.app)
- [Cua on GitHub](https://github.com/trycua/cua)
- [UFO²: The Desktop AgentOS (paper)](https://arxiv.org/html/2504.14603v2)
- [pywinauto](https://pypi.python.org/pypi/pywinauto)
- [OSWorld-Human: benchmarking the efficiency of computer-use agents](https://arxiv.org/html/2506.16042v1)
- [Epoch AI: what OSWorld tells us](https://epoch.ai/publications/what-does-osworld-tell-us-about-ais-ability-to-use-computers)
- [Windmill compared to peers](https://www.windmill.dev/docs/compared_to/peers)
- [n8n Sustainable Use License](https://docs.n8n.io/n8n-community-license/sustainable-use-license)
- [workflow-use README](https://cdn.jsdelivr.net/gh/browser-use/workflow-use@main/README.md)
- [Midscene.js on GitHub](https://github.com/web-infra-dev/midscene)
- [Magnitude README](https://raw.githubusercontent.com/magnitudedev/browser-agent/main/README.md)
- [agent-browser README](https://cdn.jsdelivr.net/gh/vercel-labs/agent-browser@main/README.md)
- [Steel Browser README](https://cdn.jsdelivr.net/gh/steel-dev/steel-browser@main/README.md)
- [UI-TARS-1.5-7B model card](https://huggingface.co/ByteDance-Seed/UI-TARS-1.5-7B)
- [OmniParser v2.0 model card](https://huggingface.co/microsoft/OmniParser-v2.0)
- [Bytebot on GitHub (archived)](https://github.com/bytebot-ai/bytebot)
- [BotCity framework core](https://github.com/botcity-dev/botcity-framework-core)
- [E2B sandbox fork docs](https://docs.e2b.dev/sandbox/fork)
- [Hatchet on GitHub](https://github.com/hatchet-dev/hatchet) and [DBOS Transact](https://github.com/dbos-inc/dbos-transact)
- [CopilotKit OpenBot (mirror)](https://sourceforge.net/projects/copilotkit-openbot.mirror/) and [Intel OpenBot README](https://raw.githubusercontent.com/isl-org/OpenBot/HEAD/README.md)

Licences, star counts and project status were read from project pages on 1 December 2026. Temporal's licence is from prior knowledge and should be rechecked before adopting.
