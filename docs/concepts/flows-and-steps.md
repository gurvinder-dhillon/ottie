---
title: "Flows and steps"
---

# Flows and steps

A **flow** is an automation: a function with an id, a typed input and a body. A **step** is a unit of work inside it whose result Ottie journals, so the flow can stop at any moment and continue later without doing anything twice.

## A flow

```ts
import { workflow, z } from "@ottie-ai/sdk";

export default workflow(
  "finance.reconcile-invoice", // lowercase, dotted: recorded on every run
  async (input) => {
    // ...steps...
    return { ok: true, invoice: input.invoice };
  },
  {
    version: "1.2.0", // optional; reports can compare versions
    input: z.object({ invoice: z.string(), amount: z.number() }), // optional; without it, any JSON input
  },
);
```

- **The input is validated first,** with the Zod schema, before anything runs or is journaled. Invalid input raises `InputValidationError`, and nothing happens.
- **A resumed run must have the same input:** a run's input is part of its journal.
- **The result** must be plain JSON: it is journaled too.

Python flows look the same, with `@step` and `@workflow` decorators and Pydantic for the input (see [Python](../guides/python.md)):

```python
from pydantic import BaseModel
from ottie import step, workflow

class Invoice(BaseModel):
    invoice: str
    amount: float

@step("reconcile-invoice", read_only=True)
def reconcile_invoice(data):
    ...

@workflow("finance.reconcile-invoice", input=Invoice)
def reconcile(data):
    return reconcile_invoice(data)
```

## Durable steps

```ts
import { step } from "@ottie-ai/sdk";

const payInvoice = step(
  "pay-invoice",
  async (invoice: string) => {
    return { invoice, paid: true }; // the real work goes here, and runs once
  },
  { retry: "never" },
);

// In the workflow function:
//   const receipt = await payInvoice(input.invoice);
```

`step(name, fn, options)` returns an ordinary async function. Each call runs `fn` and journals its result before the next step starts. When the same run is started again (same run id), a completed step **returns its journaled result without running**. That is what makes a flow safe to restart after a crash, a deploy or a reboot.

- **Name a step after what it does.** The name is its identity in the journal, traces and lockfile; renaming a step that has run makes a resume run it again.
- **A step that runs more than once in a run needs a `key`:** `step("pay-invoice", fn, { key: (invoice) => invoice })` journals each call as `pay-invoice:<key>`. The key must be the same on every resume (an id from the data, not a counter). Without one, the second call fails.
- **Arguments are not journaled.** A completed call returns its recorded result whatever it is passed, so keep the flow deterministic up to each step.
- A step called outside a running workflow throws `NotInWorkflowError`, naming the step.

The hard case is a step that was **cut off in the middle**: did the payment go through or not? Ottie never guesses. You tell it how to handle the step:

| Option | Meaning | Use it for |
| --- | --- | --- |
| `readOnly: true` | the step only reads; running it again is harmless | reading a status, a report |
| `check: (...args) => …` | a read-only probe: returns the result if the work already happened, `undefined` if not | looking the payment up before paying again |
| `idempotencyKey: (...args) => "…"` | readable in the body as `stepContext().idempotencyKey`; the target deduplicates | APIs that accept an idempotency key |
| `retry: "never"` | always pause for a person if interrupted | anything irreversible |
| `postCondition: (result, ...args) => …` | what must be true afterwards; if false, the step fails and is **not** journaled as done | checking the confirmation is on screen |

Every option that is a function receives the step's arguments (`postCondition` gets the result first). A string works for `idempotencyKey` too.

A state-changing step with none of `check`, `idempotencyKey` or `readOnly` **pauses** the run if it was interrupted, instead of repeating it: the safe default. A paused run waits until someone resolves it (`runtime.resolvePause`) and runs it again.

## The same flow with an explicit context

`workflow({ id, input, run(ctx, input) })`, with `ctx.step(name, body, options)` inside `run`, is the equivalent form: it is how flows were written before function-style steps ([ADR-009](../architecture/adr/ADR-009-function-style-steps.md)), and it stays supported. The two styles mix in one flow, and both have exactly the same step semantics.

```ts
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "finance.pay-invoice",
  input: z.object({ invoice: z.string() }),
  async run(ctx, input) {
    return ctx.step("pay-invoice", async () => ({ invoice: input.invoice, paid: true }), { retry: "never" });
  },
});
```

`flowContext()` returns that same `ctx` inside a function-style flow, for what has no function of its own yet (`runId`, `ai`, `callFlow`).

## Child flows

`flowContext().callFlow(name, flow, input)` (`ctx.callFlow` in the explicit form) runs another flow as its own durable run, and returns its typed result. A completed child never runs again; a failed child fails the step.

## AI steps

Where a step needs judgement, such as reading fields from an email, `flowContext().ai.extract` and `.classify` make one model call each, validate the answer against a schema, and are journaled like any step, so a resumed run never pays twice. They are explicit and counted. See [AI steps and model providers](../guides/ai-steps.md).

## Next

- [Pages, apps and locators](./targets-and-locators.md): what goes inside a step.
- [Runs and traces](./runs-and-traces.md): what a run records.
