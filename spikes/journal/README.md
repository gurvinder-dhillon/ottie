# Spike G-S02: step journal — in-house SQLite vs Pi Durable

**Question:** how should Taskwright implement the Phase 0 subset of ADR-004 (journaled steps, resume, `check` probes, pause instead of repeating an unprotected state-changing step)?

**Answer:** a small in-house journal on Node's built-in `node:sqlite`. Pi Durable can meet the contract too, but only with the same ADR-004 layer built on top, at the cost of 132 MB of dependencies, an experimental API and no Postgres.

## Run it

```bash
cd spikes/journal
npm run test:inhouse                       # in-house journal, zero dependencies
(cd pi && npm install) && npm run test:pi  # Pi Durable, both modes
```

`test:pi` exits non-zero on purpose: idiomatic Pi (`naive` mode) is expected to fail 3 cases; that failure is the finding.

## The shared crash test

`shared/crash-test.mjs` runs any implementation as a child process. For each of 5 steps × 4 crash points it kills the process with **SIGKILL** at that exact point, restarts it, runs it a third time, and checks the side effects recorded by a simulated external system (an fsync'd log):

| Step             | Kind                                            | Expected after a crash                               |
| ---------------- | ----------------------------------------------- | ---------------------------------------------------- |
| `read-config`    | read-only, **body runs in a Python process**    | may re-run only if interrupted                       |
| `post-invoice`   | state-changing, protected by a `check` probe    | effect exactly once                                  |
| `notify-api`     | state-changing, protected by an idempotency key | target sees one unique key                           |
| `submit-payment` | state-changing, unprotected                     | interrupted → run **pauses**, payment never repeated |
| `read-status`    | read-only                                       | may re-run only if interrupted                       |

Crash points: `before-start`, `after-start` (marker committed, body not run), `after-body` (effect happened, result not committed), `after-done`. Plus a no-crash baseline that is run twice. Every case also checks that a step completed before the crash never runs again.

**The test itself was mutation-tested:** three deliberately broken journals all failed it (removing the pause: 2 failures; re-running completed steps: 17; ignoring the check: 1).

## Results

| Implementation                                   | Crash test  | Dependencies                              | Notes                                                                                                                      |
| ------------------------------------------------ | ----------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **In-house** (`inhouse/journal.mjs`, ~130 lines) | **21 / 21** | **none** (`node:sqlite`, built into Node) | WAL, `synchronous = FULL`; one run 0.07 s                                                                                  |
| Pi Durable, idiomatic (`PI_MODE=naive`)          | 18 / 21     | 132 MB, 94 packages                       | posted the invoice twice and **paid twice** after a crash after the effect: a phase re-runs from its top (as Pi documents) |
| Pi Durable + ADR-004 layer (`PI_MODE=adr004`)    | **21 / 21** | 132 MB, 94 packages                       | needs the same started-marker / check / pause logic as the in-house journal; one run 0.11 s                                |

Result files: `results/inhouse.json`, `results/pi-naive.json`, `results/pi-adr004.json`.

**Conservative-pause mode (G-D02, ADR-004 §8).** `--allow-conservative-pause` lets an executor that records an attempt before user code runs pause instead of completing, but only if the unprotected step and every later step never ran, the earlier steps still meet the rules, and nothing repeated. The in-house journal is always tested strict. With the flag, Pi naive still fails the same 3 cases (`results/pi-naive-conservative.json`), Pi with the ADR-004 rules passes 21/21 (`results/pi-adr004-conservative.json`), and the Workflow SDK passes 21/21 (`../workflow-sdk/results/workflow-sdk-conservative.json`). A mutant executor that ran the payment and then reported "paused" failed every crash case, so the flag cannot hide a repeat.

```bash
node shared/crash-test.mjs <run.mjs> <label> --allow-conservative-pause
```

## Comparison

| Criterion                    | In-house                                            | Pi Durable 1.7.0                                                                                                                       |
| ---------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Meets ADR-004 Phase 0        | yes                                                 | only with our layer on top                                                                                                             |
| Dependency weight            | none                                                | `pi-ai` (model layer), `chord`, an image library, code mode, telemetry: 132 MB, 94 packages; matters for the Python wheel size (G-S03) |
| API stability                | ours                                                | README: _"Experimental. The API changes without notice between releases."_                                                             |
| Fit with `ctx.step`          | direct: flows are ordinary async code               | flows must be reshaped into phase state machines, or `ctx.step` built on top                                                           |
| Python step bodies           | yes (body runs in Python, result journaled by Node) | yes, same way                                                                                                                          |
| Durability setting           | `synchronous = FULL`                                | SQLite `synchronous = NORMAL`: newest commit may be lost on power failure                                                              |
| Path to Postgres (Phase 3)   | same schema, new adapter                            | no Postgres storage (memory, SQLite, JSONL, Cloudflare Durable Objects)                                                                |
| Path to Temporal (Phase 4)   | behind the `ExecutorService` contract               | would be a second engine behind the same contract anyway                                                                               |
| Sleeps, signals, child tasks | not yet (Phase 3)                                   | **mature and well designed**                                                                                                           |
| Required at start-up         | nothing                                             | `Harness.open` needs a `models` object from the model layer                                                                            |

## Decision

Build the **in-house SQLite journal** for Phase 0 (PH0-T05), starting from `inhouse/journal.mjs` and this crash test, which becomes the ADR-004 contract suite.

Pi Durable stays a **design reference** for Phase 3: its durable sleeps, signals, child tasks with wait policies, and its tool `replay: "safe"` policy closely match what PH3-T01 needs, and independently confirm the ADR-004 approach. Revisit it if its API stabilises, it adds Postgres storage, and its durable core is published without the model layer.

## Notes for PH0-T05

- Commit the started marker before the body, and the result before the next step; both done and tested here.
- Unprotected state-changing steps pause; `retry: "never"` forces a pause even with a check.
- Duplicate step names in one run are rejected.
- Still to add in PH0-T05: step result schemas, error results, a run-level lock against two processes resuming the same run, and Python-side journaling over RPC (here the Python body was called from Node).
