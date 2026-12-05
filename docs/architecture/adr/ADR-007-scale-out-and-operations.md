---
title: "ADR-007: Scale-Out and Operations Contracts"
---

<Badge type="info" text="ADR-007" /> <Badge type="tip" text="Status: Accepted (2026-12-02)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Extends ADR-006 · Linked: CAP-07, CAP-16, CAP-17, CAP-18, CAP-20, CAP-21" />

# ADR-007: Scale-Out and Operations Contracts

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Taskwright runs automations on one machine today. Teams also expect what an RPA orchestrator gives them: many runs in parallel, many machines, triggers, reports and analytics, managed workers and secrets. This ADR decides **where each of those plugs in**, now, while it is cheap. Most of the implementations come later, and many will be other people's software.

## 1. Context

**Where we stand (2026-12-02, after PH0-T11, PH0-T12 and PH0-T09).** A local experiment on `main` measured how runs behave in parallel:

| Scenario | Result |
| --- | --- |
| 4 runs in parallel in one process | all completed, 236 ms against about 800 ms one after another |
| 4 processes sharing one journal file | **all crashed** with `database is locked`; fixed by PH0-T22 (#111): busy timeout and a lease per run |
| 2 processes resuming the same run | kept apart only by luck; fixed by the run lease in PH0-T22 |

**Who asks for these features.** Most of our users come from UiPath, Automation Anywhere or Power Automate, and buy an orchestrator as much as a designer. Its features are table stakes for enterprise adoption:

- queues and schedules;
- robots on many machines;
- dashboards;
- credential stores;
- audit.

They are also the least differentiating and most expensive part to build and maintain.

**What the roadmap already has.**

- **Phase 1:**
  - PH1-T08: local vault and OS keychain.
  - PH1-T09 and PH1-T10: traces, OpenTelemetry export and a trace viewer.
- **Phase 3:**
  - PH3-T01: Postgres journal and remote dispatch.
  - PH3-T02: control plane with scheduler and triggers.
  - PH3-T03: queues.
  - PH3-T05: external vaults.
  - PH3-T06: RBAC and audit.
  - PH3-T07: machine pool.
- **Phase 4:**
  - PH4-T01: Temporal and Airflow.
  - PH4-T04: sandbox fleets.
  - PH4-T08: hosted offering.

**What is missing:**

- **No contract for where a worker comes from:** a local process, Docker, a VM or a cloud sandbox.
- **No contract for querying runs and exporting reports.**
- **No identity fields on runs and events:** project, environment, flow version, trigger, worker. Adding them after data exists means migrations, and users' dashboards breaking.
- **No analytics item on the roadmap.**

## 2. Decision

1. **Parallelism has three levels, and the run is the unit.**
   - **Inside a run, steps run one at a time** (ADR-004, Phase 0), so a run is always resumable.
   - **Parallelism means many runs:**
     - in one process (works today);
     - in many processes on one machine (PH0-T22);
     - on many machines, through an executor whose journal every machine can reach: Postgres in PH3-T01, or a Temporal, DBOS or Workflow SDK executor plugin.
   - Fan-out inside one flow ("process these 500 invoices") is expressed as **child runs** (PH3-T01's `callFlow`), not as parallel steps.
2. **Capacity is declared, because the operating system limits desktop work.**
   - A desktop session can be driven by one run at a time. Web runs can share a machine through browser contexts.
   - Each worker declares its capacity: for example web slots, desktop sessions, operating system, installed apps and labels. Dispatch matches a run's requirements to it.
   - This keeps "parallel desktop automation" honest: more desktops means more sessions or machines, never two runs on one screen.
3. **One new contract, and two existing ones extended.** No operations feature gets its own engine in the core. Each is added where it belongs:

   | Service | What changes | Default (one machine) | Bring your own |
   | --- | --- | --- | --- |
   | `workers` (**new**) | provide a place to run: capacity, labels, start, health, stop | the local process (and its child processes) | Docker, VMs, Windows VDI, cloud sandboxes (Steel, Browserbase, E2B), Kubernetes |
   | `executor` (extended) | querying runs, steps and events by project, environment, flow, status and time, which its `getRun`, `listRuns` and `steps` already begin | the journal (SQLite) | Postgres (PH3-T01), Temporal, DBOS |
   | `trace` (extended) | metrics next to traces: runs, durations, failure and pause rates, `model_calls`, cost; exports as JSON, CSV or OpenTelemetry | OpenTelemetry exporters | Grafana, Datadog, New Relic, Prometheus, a warehouse |

   `triggers` and `queues` stay in the ADR-006 catalogue, with the CLI called by cron, CI or Airflow as the default trigger (pattern B in the SDK design) until the control plane (PH3-T02, PH3-T03). `secrets` is unchanged.

   We considered separate `runs` and `telemetry` services and rejected them: they would duplicate the executor's queries and the `trace` service, and add two contracts to version and maintain.
4. **Every run and event carries identity from now on:**
   - `project`;
   - `environment` (for example dev, staging or prod);
   - `flow` id and version;
   - `trigger` (kind and id);
   - `worker` (id and host);
   - a run id that is unique across machines.

   The journal and the event schema get these fields before the Phase 0 exit test. Reports, RBAC, audit and dashboards all filter on them.
5. **Environments are profiles.** A project's configuration defines environments (ADR-006 profiles). Each one chooses its providers, its secrets backend, and the trigger and worker settings. The same flow then runs on a laptop with `.env` secrets and in production with Vault, without code changes.
6. **Wrap, don't build** (ADR-006 §3), for operations above all. Taskwright builds:
   - the contracts;
   - the defaults for one machine;
   - thin adapters;
   - the self-hostable control plane (Phase 3).

   We do **not** build an analytics engine, a scheduler engine, a message queue or a secret manager. Dashboards in the open-source product are a run list and the trace viewer; full analytics belong to the hosted offering (PH4-T08) or the user's own OpenTelemetry backend.

## 3. Roadmap Changes (Created on Acceptance)

| ID | Item | Phase |
| --- | --- | --- |
| PH0-T23 ([#114](https://github.com/gurvinder-dhillon/taskwright/issues/114)) | Run identity on runs and events (project, environment, flow version, trigger, worker, globally unique run id) in the protocol, journal, SDK and CLI | 0, before PH0-T18 |
| PH1-T24 ([#115](https://github.com/gurvinder-dhillon/taskwright/issues/115)) | Run queries and reports: filters on the executor contract, `taskwright runs --json` and CSV export, metrics through the `trace` service | 1, extends PH1-T09 |
| PH1-T25 ([#116](https://github.com/gurvinder-dhillon/taskwright/issues/116)) | Environment profiles: per-environment providers, secrets and settings in project configuration | 1 |
| PH3-T10 ([#117](https://github.com/gurvinder-dhillon/taskwright/issues/117)) | `workers` contract with capacity-aware dispatch, and three providers (local, Docker, one cloud sandbox) | 3, before PH3-T07 |

PH3-T02 (triggers) and PH3-T03 (queues) are amended to implement the contracts in section 2.3. PH4-T08 (hosted offering) is amended to include analytics dashboards.

## 4. Alternatives Considered

- **Build a full orchestrator now.** Rejected: it would pull Phase 3 into Phase 0 and multiply what we maintain before a single user has run a flow.
- **Rely on Temporal for anything beyond one machine.** Rejected as the only path, though kept as an executor plugin (PH4-T01): it is too heavy for teams with one machine or a handful.
- **Add the contracts when Phase 3 starts.** Rejected for identity and configuration: those shape stored data and user code, so changing them later means migrations and broken flows. The `workers` contract can wait until PH3-T10, because no stored data depends on it.

## 5. Consequences

- One new contract to version (`workers`), plus extensions to `executor` and `trace`. Each needs a conformance test and at least two implementations before it is called stable.
- The protocol's event schema and the journal schema change once more (PH0-T23), now, while there is no production data.
- Users can scale out by bringing their own executor, workers, secrets, triggers and telemetry backend. Our maintenance stays the contracts and the defaults for one machine.
- The commercial line is clear: the open-source kernel and the self-hostable control plane cover operations; hosted fleets and analytics are the paid offering.

## 6. Proof Required to Accept

- PH0-T22 is merged: several processes per journal and a lease per run, with multi-process tests in CI. Done in #112.
- A maintainer reviews this ADR and the roadmap changes in section 3, and the issues are created from it. Accepted by the maintainer on 2026-12-02, after the proposal was slimmed to one new contract.

## Amendment: Child Runs on One Machine (PH1-T37, 2026-12-03)

Section 2.2 places child runs (`callFlow`) in PH3-T01. Child runs **on one machine** landed early, in PH1-T37 (ADR-004 §12): `ctx.callFlow(name, flow, input)`, with the trigger `{ kind: "flow", id: <parent run id> }` recorded in the run identity of section 2.4. Dispatching child runs to other workers remains PH3-T01.
