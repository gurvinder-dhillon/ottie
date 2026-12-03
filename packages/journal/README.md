# @taskwright/journal

The Taskwright step journal: the Phase 0 subset of the step execution contract (ADR-004). It runs on Node's built-in `node:sqlite` (Node 22.13 or later) and has no other dependencies.

```ts
import { Journal } from "@taskwright/journal";

using journal = new Journal(".taskwright/journal.db");
const outcome = await journal.run("invoice-INV-1", async (ctx) => {
  const config = await ctx.step("read-config", () => readConfig(), { readOnly: true });
  await ctx.step("post-invoice", () => erp.post(config), { check: () => erp.find("INV-1") ?? undefined });
  await ctx.step("notify", ({ idempotencyKey }) => api.notify(idempotencyKey), { idempotencyKey: "notify-INV-1" });
  return ctx.step("submit-payment", () => bank.pay(100)); // unprotected: pauses, never repeats
});
// outcome.status: "completed" | "paused" (a person decides) | "failed" (resume to continue)
```

- **Durable steps:** each step's result is committed before the next step starts. On resume, completed steps return their journaled result without running.
- **At-least-once, made safe.** When a step was interrupted:
  - `readOnly` steps run again;
  - steps with an `idempotencyKey` run again with the same key;
  - a `check` probe runs first, and if it returns a value the step is marked done with that value;
  - an unprotected state-changing step, or one with `retry: "never"`, pauses the run for a person.
- **Resolving a pause:** with `journal.resolvePause(runId, { step, result })` a person confirms what happened; with `{ step, rerun: true }` they allow the step to run again.
- **Guard rails:**
  - Steps must be deterministic: if the order differs on resume, the run fails with `NonDeterminismError`.
  - Step names are unique, and steps run one at a time.
  - Results must be plain JSON.
- **Steps in other processes (ADR-004 §2.6):** `serveJournalRpc` serves the `journal/*` JSON-RPC methods, so a step body can run in Python and its result is journaled by the kernel.
- **Executor service (ADR-006):** `journalExecutorPlugin({ path })` provides the default `executor` service, and `getExecutor(kernel.services)` returns whichever executor is loaded.

## Run identity

`journal.run(runId, workflow, { identity })` records who and what a run belongs to (ADR-007 §2.4):

- the project and environment;
- the flow id and version;
- the trigger;
- the worker.

Every event carries the project, environment and flow id. `listRuns({ project, environment, flowId, status, triggerKind, triggerId, since, until, limit })` filters on them (ADR-007 §2.3, PH1-T24). Executor plugins can verify their query implementation with the exported `runExecutorQueryConformance(factory)` helper.

A run keeps its project, environment and flow for its whole life: resuming it as anything else throws `RunIdentityMismatchError`. The worker is updated to whoever runs it last.

## Several processes

Many processes can share one journal file: the journal waits for locks rather than failing.

Each run has a **lease**, so only one worker runs it at a time:

- A second process gets `RunLeasedError`.
- A worker whose expired lease was taken over gets `LeaseLostError` before its next write.
- The owner renews the lease while it runs (`leaseMs`, default 30 s).
- On the same machine, a crashed owner's run is taken over at once. From another machine, only after the lease expires.

## Contract suite

`contract/crash-test.mjs` is the ADR-004 contract suite, and every executor must pass it. It kills the process with SIGKILL at 4 points in each of 5 steps, restarts it, runs it again, and counts the real side effects.

```bash
pnpm --filter @taskwright/journal test:contract                                     # this journal, strict
node contract/crash-test.mjs path/to/run.mjs my-executor --allow-conservative-pause # an executor plugin
```

`contract/run-journal.mjs` shows how to write `run.mjs` for an executor. An executor that records an attempt before user code runs may pass with `--allow-conservative-pause` (ADR-004 §9). No executor may ever repeat a side effect.

Licence: Apache-2.0.
