---
title: "ADR-004: Step Execution Contract"
---

<Badge type="info" text="ADR-004" /> <Badge type="tip" text="Status: Accepted (2026-12-01)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Linked: CAP-16, CAP-17" />

# ADR-004: Step Execution Contract — Journaled, At-Least-Once, Verified Before Retry

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Defines what `ctx.step()` guarantees, so workflow code is safe to resume after a crash and safe to run on any executor (built-in journal now, Temporal later). This is decided before Phase 0 code because it shapes the public SDK and is very hard to change later.

## 1. Context

Durable execution engines replay a workflow after a crash and skip steps whose results are already recorded. That works for pure computation and idempotent API calls. It does not work for UI actions: if a worker crashes just after clicking **Pay** but before the result is recorded, a naive replay clicks **Pay** again. Exactly-once execution of a UI action is impossible to guarantee; the contract has to say what happens instead.

## 2. Decision

1. **The step is the unit of durability.** Workflow code between steps must be deterministic (no clock, random or I/O outside a step). Each step has a stable name unique within the run.
2. **Results are journaled.** When a step finishes, its serializable result is written to the run's journal before the next step starts. On resume, completed steps return their journaled result without running again.
3. **Execution is at-least-once.** A step that started but has no journaled result may run again on resume. The SDK documents this plainly.
4. **Side-effecting steps declare how to stay safe**, using one or more of:
  - `idempotencyKey`: passed to APIs and queues that support it.
  - `check`: a read-only probe run *before* a retry ("is invoice 123 already posted?"). If it reports done, the step is marked complete without acting again.
  - `postCondition`: what must be true after the step (also used to verify heals, see ADR-005).
  - `retry: "never"`: the run pauses and asks a person instead of retrying.
5. **Default for UI steps that change state:** without `check` or `idempotencyKey`, an interrupted state-changing UI step is *not* retried automatically; the run pauses for a person. Read-only steps retry freely. Safe beats fast.
6. **Python steps run in Python.** The journal lives in the kernel; a Python step body executes in the Python process and its result is sent to the kernel over RPC to be journaled.
7. **Phase 0 scope:** `step`, journaling and resume on SQLite. `sleep`, `waitForSignal`, Postgres and the Temporal executor come later behind the same contract.

## 3. Sketch

```
await ctx.step("post-invoice", async () => {
  await erp.locator("role=button[name='Post']").click();
}, {
  check: async () => erp.locator(`role=row[name*='${invoice.no}'] >> text=Posted`).isVisible(),
  postCondition: async () => erp.locator("text=Document posted").isVisible(),
});
```

## 4. Alternatives Considered

- **Claim exactly-once:** rejected; it is not true for UI actions and would mislead users in finance workflows.
- **Always retry:** rejected; duplicate payments and records are worse than a paused run.
- **No durability in Phase 0:** rejected; retrofitting step semantics breaks every workflow already written.

## 5. Consequences

- Authors think about side effects explicitly; the coding agent prompts and MCP `try_step` tool should suggest `check` probes for state-changing steps.
- Every executor plugin must pass the same contract test suite (below), which is how "runs identically on the built-in journal and Temporal" is proven rather than claimed.

## 6. Proof Required to Accept

- Contract test: kill the process (SIGKILL) at every step boundary and mid-step of a fixture workflow; assert completed steps never re-run, read-only steps retry, and a state-changing step without `check` pauses instead of repeating.
- Contract test: a step with `check` that reports done is not re-executed after a crash (the fixture counts side effects).

## 7. Spike Evidence (G-S02, 2026-12-01)

::: tip Both proofs above exist and pass
Spike `spikes/journal/` implements the Phase 0 subset on Node's built-in `node:sqlite` (no dependencies) and passes a shared crash test: SIGKILL at 4 points in each of 5 steps, plus a baseline, **21 / 21**. The test was mutation-tested: removing the pause, re-running completed steps, or ignoring `check` each make it fail.

Pi Durable 1.7.0 was run through the same test. Idiomatic Pi (one phase per step) failed 3 cases: a crash after the effect repeated the invoice and the payment, because a phase re-runs from its top. With the same started-marker / check / pause layer on top it passed 21 / 21, but brings 132 MB of dependencies, an experimental API and no Postgres storage.

**Decision:** PH0-T05 builds the in-house journal; the crash test becomes this ADR's contract suite. Pi Durable remains the design reference for sleeps, signals and child tasks in Phase 3. Details: `spikes/journal/README.md`.
:::

## 8. Amendment Proposed by G-S06 (2026-12-02)

::: warning Allow a conservative pause for external executors
External executors (the Workflow SDK, Temporal) record an attempt before user code runs. If the process dies in that instant, they cannot tell a step that never began from one that was interrupted, so they pause an unprotected state-changing step that may not have started. That is safe (nothing is repeated) but stricter than the in-house journal. Proposal: the contract suite accepts a *conservative pause* in that window for executor plugins, and still fails any executor that repeats a side effect. The in-house journal stays strict. To be decided with G-D02.
:::

## 9. Amendment Decision (G-D02, accepted 2026-12-02)

::: tip Adopted: a conservative pause is allowed for executor plugins, never a repeat
**Rule.** An executor that records an attempt before user code runs may pause a run that the strict rules expect to complete, but only if the unprotected state-changing step and every later step have **no** side effects, the earlier steps still meet sections 2 to 6, and running the run again stays paused. Any executor that repeats a side effect fails, in either mode. The in-house journal (the default executor) is always tested strict.

**Contract suite.** The crash test gained `--allow-conservative-pause` (strict stays the default); it moves into the journal package with PH0-T05. Results:

- In-house journal, strict: **21 / 21**.
- Workflow SDK local World: **19 / 21** strict, **21 / 21** with the flag (the two cases are reported as *paused (conservative)*).
- Pi naive with the flag: still fails the same 3 cases, so the flag hides no repeat. Pi with the ADR-004 rules: 21 / 21.
- Mutant executor that ran the payment and then reported "paused": every crash case failed under the flag.

Evidence: `spikes/journal/results/`, `spikes/workflow-sdk/results/workflow-sdk-conservative.json`, and the G-D02 pull request.
:::

## 10. Implemented in PH0-T05 (2026-12-02)

::: tip The contract suite now lives with the journal
`@taskwright/journal` (`packages/journal`) implements sections 2.1 to 2.6 and 2.7 for Phase 0: journaled steps, resume, `readOnly`, `idempotencyKey`, `check` probes, `retry: "never"` and pause instead of repeat. It also adds:

- **Determinism check:** on resume, the nth step must have the same name as the journaled nth step.
- **Plain-JSON results:** results must be plain JSON, and the error says where they aren't.
- **Resolving a pause:** a person confirms the result, or allows the step to run again.
- **Python steps over RPC (§2.6):** `journal/runBegin`, `journal/runEnd`, `journal/stepBegin`, `journal/stepProbed` and `journal/stepComplete`.

The journal is provided as the default `executor` service (ADR-006).

`postCondition` is not part of Phase 0; it arrives with PH1-T02.

**Contract suite:** `packages/journal/contract/crash-test.mjs`, with the fixture in the same folder. CI runs it on every change to the journal:

- The journal passes 21 / 21 in strict mode.
- Three deliberately broken executors must fail it:
  - one that journals nothing (21 failures);
  - a payment step wrongly declared read-only (the 2 payment cases);
  - an executor that pauses after the payment ran, under `--allow-conservative-pause` (19 failures).

The G-S02 and G-S06 spikes (`spikes/journal`, `spikes/workflow-sdk`) were deleted in the same change, following the spike lifecycle. Their code and result files remain in git history, at commit `a64142b` on `main`.
:::

## 11. Several Processes and Run Ownership (PH0-T22, 2026-12-02)

::: tip One owner per run, many processes per journal
A local experiment found two problems. Four processes sharing one journal file all failed with `database is locked`, and two processes resuming the same run were kept apart only by luck. The journal now:

- **Waits for locks:** it waits for other processes' SQLite locks (a busy timeout), including while a new journal file is first set up.
- **Leases each run.** The lease records an owner, a host, a process id and an expiry, and is taken inside the same write transaction that reads the run:
  - Only the owner writes to the run.
  - A second worker gets `RunLeasedError` instead of running steps.
  - A worker whose lease was taken over gets `LeaseLostError` before its next write.
- **Renews the lease** with a heartbeat while the owner runs, and releases it when the run completes, pauses or fails.
- **Takes over crashed runs safely:**
  - On the same machine, a crashed owner (its process is gone) is taken over at once, so crash and resume stay immediate (sections 6 and 7).
  - From another machine, a run is taken over only after its lease expires.
  - A live owner on the same machine is never taken over.

This is the base for remote dispatch across machines (PH3-T01). Schema version 3 adds the lease columns, and older journals are upgraded in place.
:::


## 12. Child Runs (PH1-T37, 2026-12-03)

::: tip One flow calls another durably
`ctx.callFlow(name, flow, input)` in the SDK runs another flow as a **child run** and returns its result:

- **Its own run.** The child has its own journal entries, events and identity, under the run id `<parent run id>/<name>`. Its trigger is `{ kind: "flow", id: <parent run id> }`.
- **A step of the parent.** The call is journaled in the parent as a step whose idempotency key is the child's run id. Re-running the step resumes the child, or replays its result if it already completed. A completed child never runs again.
- **Failure and pause propagate.**
  - A failed child fails the calling step with `ChildRunFailedError`; flow code can catch it. Running the parent again retries the child.
  - A paused child pauses the parent at the calling step. `runtime.resolvePause(<child run id>, …)` resolves the child and releases every parent waiting on it, so running the top-level run again continues the chain.
- **Executor contract 0.3.0** adds what this needs, and nothing else:
  - A step body may throw `PauseRequestError` to pause the run at that step instead of failing it.
  - `listRuns` filters by trigger kind and id, so a run's children can be listed (`taskwright runs --parent <run id>`).

Proof:

- `packages/sdk-ts/src/callflow.crash.test.ts` uses the method of section 6. It SIGKILLs a parent and child pair at every fault point of every step (24 cases), restarts it, and checks the external system. Check-protected effects happen once, idempotent effects carry one key, and the unprotected child step pauses the parent instead of repeating. The case is resolved by a person on the child.
- The same suite fails when the calling step loses its idempotency key.

`postCondition` (section 10 says it arrives with PH1-T02) shipped in PH0-T16. PH1-T02 was folded into PH1-T03.

Child runs execute in the same process as their parent. Running them on other workers (remote dispatch) stays in PH3-T01, and queues stay in PH3-T03.
:::
