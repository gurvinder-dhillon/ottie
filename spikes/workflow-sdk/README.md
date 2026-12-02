# Spike G-S06: Vercel Workflow SDK as the default executor

**Question:** should a Workflow SDK World (Apache-2.0) be Taskwright's default `executor` (ADR-006) instead of the in-house journal from G-S02? G-S02 compared only Pi Durable with an in-house journal.

**Answer:** not as the default for now. It runs our fixture in a plain Node process and never repeats a side effect after a crash, but it needs a compile step for flow code, an embedded HTTP server and 39 MB of runtime, and it pauses conservatively in one crash window where the in-house journal completes. It is a strong candidate for an **executor plugin** behind ADR-006's contract, and for reconsideration when Phase 3 needs sleeps, signals and Postgres.

## Run it

```bash
cd spikes/workflow-sdk
npm ci                               # workflow 5.6.1 (pinned)
npx workflow build                   # compiles workflows/flow.mjs into .well-known/workflow/v1/ (git-ignored)
node ../journal/shared/crash-test.mjs run.mjs workflow-sdk-local   # the G-S02 crash test, strict; writes ../journal/results/
node ../journal/shared/crash-test.mjs run.mjs workflow-sdk-conservative --allow-conservative-pause   # ADR-004 §8 (G-D02)
```

`workflows/flow.mjs` is the **same fixture** as G-S02 (`spikes/journal/shared/fixture.mjs`: five steps, an fsync'd log of real side effects, the same crash points) expressed as `"use workflow"` / `"use step"` functions, with the ADR-004 rules inside each step: on a re-run (`getStepMetadata().attempt > 1`) a read-only step runs again, a check-protected step probes first, an idempotent step re-runs with its stable key, and an unprotected state-changing step throws `FatalError` (pause) instead of repeating.

`run.mjs` hosts it in a plain Node process: it serves the generated flow handler over a local HTTP port, **starts the World** (`(await getWorld()).start()`), starts or resumes the run and waits for its result. The local World stores everything in SQLite (`node:sqlite`) in the case's own directory.

## Results (macOS 26, Node 26, workflow 5.6.1, @workflow/world-local 5.4.1)

| Executor                      | Crash test                                                                                                                                                                   | Runtime added to the kernel                                                                        |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| In-house journal (G-S02)      | **21 / 21**                                                                                                                                                                  | none                                                                                               |
| **Workflow SDK, local World** | **19 / 21** strict, identical in 3 runs (`results/workflow-sdk-local.json`); **21 / 21** with `--allow-conservative-pause` (`results/workflow-sdk-conservative.json`, G-D02) | 39 MB, 62 packages (`@workflow/core` + `@workflow/world-local`); the compiled flow bundle is 12 MB |

**No case repeated a side effect.** The two failures are the same situation: the process dies at the instant the unprotected `submit-payment` step begins (`submit-payment:before-start`, which is the same point as `notify-api:after-done`). The SDK records `step_started` before user code runs, so on restart the step is attempt 2 and the run **pauses for a person** although nothing was paid. The in-house journal records its own "started" marker inside the step, so it can tell the step never began and completes the run. This is conservative, not unsafe, and it cannot be closed from outside the SDK. Any external executor that records an attempt before user code runs (Temporal records `ActivityTaskStarted` the same way) will behave alike.

## Findings

1. **A plain Node host works**, through the standalone build (`workflow build`) and a small HTTP adapter. No web framework is needed.
2. **Gotcha: the host must call `world.start()`.** Without it, recovery never runs: a restarted process waited forever on a run whose step was "started" by the dead process (the docs mention an ownership lease of about 14 minutes). Framework integrations call it; a hand-written host must. Found by the crash test, fixed in `run.mjs`.
3. **Flow code needs a compiler.** `"use workflow"` / `"use step"` are compiled by an SWC plugin; code that calls `start()` must also be transformed, or reference the workflow ID (`run.mjs` does the latter, relying on the transform's ID format). Taskwright flows today are plain code run by `taskwright run`; a compile step adds friction for agent-authored and Python flows.
4. **Execution model:** queued steps are delivered to the host as HTTP requests to its own flow route (with a queue key), even locally. That is an extra moving part on a desktop worker.
5. **Python:** step bodies that run in a Python process work (the fixture's `read-config`), as with the journal. The SDK's own Python SDK is in beta and built around Vercel's platform.
6. **Postgres World not tried:** no Postgres on the spike machine, and its README calls it a reference implementation that ships without authentication and is not tuned for production. It belongs with PH3-T01, when Postgres arrives.
7. **What it offers that the journal does not yet:** durable sleeps, hooks and webhooks, streams, a run inspector UI (`workflow web`), Worlds for Postgres, Vercel and Cloudflare, and a community World manifest. Releases are frequent (several a week) with a recent major version.

## Decision

- **Default executor for Phase 0: the in-house journal** (PH0-T05). It passes 21/21, adds no dependencies and no compile step, and keeps flows as plain code in TypeScript and Python.
- **Workflow SDK: an executor plugin**, not the default. ADR-006 makes the executor a replaceable service; a Workflow SDK executor can be offered to teams who want its Worlds and UI.
- **The ADR-004 contract suite should allow a "conservative pause"** for executors that record an attempt before user code runs: pausing an unprotected step that may not have started is safe; repeating one that may have run is not. The in-house journal stays strict. **Decided in G-D02** (ADR-004 §8): the crash test gained `--allow-conservative-pause`, and this executor passes 21/21 under it.
- **Revisit at PH3-T01** (sleeps, signals, Postgres, remote workers): adopting a World there may cost less than building those features into the journal.
