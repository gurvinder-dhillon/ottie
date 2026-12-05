---
title: "Flows and steps"
---

# Flows and steps

A **flow** is an automation: a function with an id, a typed input and a body. A **step** is a unit of work inside it whose result Ottie journals, so the flow can stop at any moment and continue later without doing anything twice.

## A flow

```ts
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "finance.reconcile-invoice", // lowercase, dotted: recorded on every run
  version: "1.2.0", // optional; reports can compare versions
  input: z.object({ invoice: z.string(), amount: z.number() }),
  async run(ctx, input) {
    // ...steps...
    return { ok: true };
  },
});
```

- **The input is validated first,** with the Zod schema, before anything runs or is journaled. Invalid input raises `InputValidationError`, and nothing happens.
- **A resumed run must have the same input:** a run's input is part of its journal.
- **The result** must be plain JSON: it is journaled too.

Python flows look the same, with Pydantic for the input:

```python
from pydantic import BaseModel
from ottie import workflow

class Invoice(BaseModel):
    invoice: str
    amount: float

@workflow(id="finance.reconcile-invoice", input=Invoice)
def reconcile(ctx, data):
    ...
```

## Durable steps

```ts
const receipt = await ctx.step("pay", async (step) => {
  return portal.pay(input.invoice); // runs once
});
```

`ctx.step(name, body, options)` runs `body` and journals its result before the next step starts. When the same run is started again (same run id), a completed step **returns its journaled result without running**. That is what makes a flow safe to restart after a crash, a deploy or a reboot.

The hard case is a step that was **cut off in the middle**: did the payment go through or not? Ottie never guesses. You tell it how to handle the step:

| Option | Meaning | Use it for |
| --- | --- | --- |
| `readOnly: true` | the step only reads; running it again is harmless | reading a status, a report |
| `check: () => …` | a read-only probe: returns the result if the work already happened, `undefined` if not | looking the payment up before paying again |
| `idempotencyKey: "…"` | passed to the body as `step.idempotencyKey`; the target deduplicates | APIs that accept an idempotency key |
| `retry: "never"` | always pause for a person if interrupted | anything irreversible |
| `postCondition: (result) => …` | what must be true afterwards; if false, the step fails and is **not** journaled as done | checking the confirmation is on screen |

A state-changing step with none of `check`, `idempotencyKey` or `readOnly` **pauses** the run if it was interrupted, instead of repeating it: the safe default. A paused run waits until someone resolves it (`runtime.resolvePause`) and runs it again.

## Child flows

`ctx.callFlow(name, flow, input)` runs another flow as its own durable run, and returns its typed result. A completed child never runs again; a failed child fails the step.

## AI steps

Where a step needs judgement, such as reading fields from an email, `ctx.ai.extract` and `ctx.ai.classify` make one model call each, validate the answer against a schema, and are journaled like any step, so a resumed run never pays twice. They are explicit and counted. See [AI steps and model providers](../guides/ai-steps.md).

## Next

- [Pages, apps and locators](./targets-and-locators.md): what goes inside a step.
- [Runs and traces](./runs-and-traces.md): what a run records.
