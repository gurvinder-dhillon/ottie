---
title: "Debug and repair a failed run"
---

# Debug and repair a failed run

When a run fails, Ottie has already recorded what you need to fix it, and a fix can resume the same run.

::: tip You will learn

- how to find a failed run and see what happened;
- how `ottie fix` points at the broken line and suggests a selector;
- how to resume safely, and what to do with a paused run.
  :::

## 1. Find the run

```bash
ottie runs --status failed
ottie runs <run-id> --steps
```

## 2. Look at it

Run with `--trace` while developing and in test environments:

```bash
ottie run flows/submit-invoice.ts --input-file inputs/invoice.json --trace
ottie trace <run-id> --open
```

The viewer shows every step and action with the line of code that called it, the screen before and after, screenshots, network requests and heals. Secrets are masked.

## 3. Diagnose

```bash
ottie fix <run-id> --flow flows/submit-invoice.ts
```

It reports the failed step and action, the flow's `file:line:column`, the failing screen (from the trace), the elements the broken selector most likely meant, and heals that were skipped and why. `--json` gives the same to a coding agent; through MCP it is the `diagnose_run` tool.

## 4. Patch and resume

Fix the line, then resume the **same** run:

```bash
ottie fix <run-id> --flow flows/submit-invoice.ts --retry
```

The run keeps its id and original input. Completed steps return their recorded results; the failed step runs with your fix. Do not start a new run to retry a process that already changed something.

## 5. Heals

If a step with a `postCondition` healed a broken selector, the run completed and recorded the heal. Review it, then accept it into the lockfile:

```bash
ottie fix <run-id> --flow flows/submit-invoice.ts --apply-heals
git diff flows/
```

Fix the selector in the code too, so the next change does not stack on a heal. See [Healing and lockfiles](../concepts/healing.md).

## Paused runs

A run pauses when a step that must not repeat was interrupted: Ottie cannot know whether the payment went through. `ottie fix <run-id>` names the paused step and shows the run's input. Check the target system, then record what you found and continue the run:

```bash
# It did not happen: let the step run again.
ottie fix the-paused-run-id --flow flows/pay-invoice.ts --confirm-not-done --retry
# It happened: record its result, and continue after it.
ottie fix the-paused-run-id --flow flows/pay-invoice.ts --confirm-done '"confirmed in the portal"' --retry
```

A coding agent asks you before it runs either one. The same from code:

```ts
import { createLocalRuntime } from "@ottie-ai/sdk";
import payInvoice from "../flows/pay-invoice.ts";

const runtime = await createLocalRuntime();
try {
  const runId = "the-paused-run-id";
  await runtime.resolvePause(runId, { step: "pay", result: "confirmed in the portal" });
  // Or, it did not happen: await runtime.resolvePause(runId, { step: "pay", rerun: true });
  console.log(await runtime.run(payInvoice, { invoice: "INV-1" }, { runId }));
} finally {
  await runtime.dispose();
}
```

## Common failures

| Error                     | Meaning                                                       |
| ------------------------- | ------------------------------------------------------------- |
| `ActionFailedError`       | no element matched in time, or more than one did              |
| `PostConditionError`      | the step ran, but what it should have caused did not happen   |
| `InputValidationError`    | the input does not match the flow's schema; nothing ran       |
| `DriverNotInstalledError` | a driver plugin is missing: run `ottie doctor`                |
| `ModelCallBudgetError`    | the run asked for more AI calls than `modelCallBudget` allows |
