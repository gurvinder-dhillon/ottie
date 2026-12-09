---
title: "Write flows in Python"
---

# Write flows in Python

The Python SDK gives the same runtime and guarantees. Your flow runs in Python; the Ottie kernel (the CLI) journals steps, drives pages and apps, and keeps secrets out of your process.

## Set up

```bash
npm install -g ottie @ottie-ai/provider-playwright     # the kernel
pip install ottie                                      # or: uv add ottie
ottie doctor
```

Create the project's `ottie.config.json`, as for TypeScript (`ottie init` writes one). Until the first alpha is published, [install from source](../getting-started/installation.md#from-source) and point `OTTIE_KERNEL` at the CLI's `bin.js`.

## A flow

A flow is a function of its input, and each step is a named function decorated with `@step`:

```python
from pydantic import BaseModel
from ottie import Runtime, secret, step, web, workflow


class Invoice(BaseModel):
    portal: str
    number: str


@step("submit", retry="never", post_condition=lambda status, _page, invoice: invoice["number"] in status)
def submit(page, invoice):
    page.locator("id=invoice-number").fill(invoice["number"])
    page.locator("id=api-key").fill(secret("PORTAL_API_KEY"))
    page.locator("role=button[name='Submit invoice']").click()
    status = page.locator("id=status")
    status.wait_for(has_text=invoice["number"])
    return status.text_content()


@workflow("finance.submit-invoice", input=Invoice)
def submit_invoice(invoice):  # the validated input, as a dict
    page = web.open(invoice["portal"])
    return submit(page, invoice)


if __name__ == "__main__":
    with Runtime(project="acme-finance") as runtime:
        print(runtime.run(submit_invoice, {"portal": "https://portal.example", "number": "INV-1"}, run_id="inv-1"))
```

`run` returns `Completed`, `Paused` or `Failed`. Running the same `run_id` again resumes.

## Steps

Each call of a `@step` function is one journaled step ([ADR-009](../architecture/adr/ADR-009-function-style-steps.md)), with the same guarantees as `ctx.step`. On resume, a completed call returns its recorded result without running.

- **Name steps after what they do.** The name is the step's identity in the journal and the lockfile, so renaming the function does not orphan a run.
- **Every state-changing step declares how it may be retried:** `check=`, `idempotency_key=` or `retry="never"`. Without one, an interrupted call pauses the run. A read-only step says `read_only=True`.
- **Options that are functions receive the step's arguments:** `check(page, invoice)`, `idempotency_key(invoice)`, `post_condition(result, page, invoice)`.
- **A step called more than once in a run needs a `key`**, which must stay the same on every resume:

  ```python
  @step("pay", idempotency_key=lambda invoice: invoice["id"], key=lambda invoice: invoice["id"])
  def pay(invoice): ...

  @workflow("finance.pay-all")
  def pay_all(invoices):
      return [pay(invoice) for invoice in invoices]  # journaled as pay:<id>
  ```

- **The arguments are not journaled.** Keep the flow deterministic up to each step.
- **Outside a running workflow,** a step raises `NotInWorkflowError`. Test its logic as a plain function, or run the flow with a `Runtime`.

`web.open`, `desktop.launch` and `secret(name)` find the run on their own: pages and apps are traced and closed when the run ends. `flow_context()` returns the run's context (`run_id`, `ai`), and `step_context()` the running step's (`idempotency_key`).

The older form still works and mixes with the new one: `@workflow(id="...")` with `def flow(ctx, data)`, and `ctx.step("name", body, ...)` inside it.

## Differences from TypeScript

- Names are `snake_case`; step options are keyword arguments (`read_only`, `idempotency_key`, `retry`, `check`, `post_condition`, `key`).
- `@step` and `@workflow` are decorators; the workflow id comes first.
- The input is validated with Pydantic and reaches the flow as a dict. With no schema and no input, the flow receives `None`.
- Async code uses `AsyncRuntime`, `async def` flows and steps, and `await` on every step call and action.
- Resolving a paused run is done from TypeScript today.

## Library mode

Drive a page or app from any script, with no journal:

```python
from ottie import secret, web

with web.open("https://portal.example.com") as page:
    page.locator("name=Password").fill(secret("PORTAL_PASSWORD"))
```

Outside a workflow, `web.open` gives a library page with its own kernel; inside one, it opens the page in the run.

See [Library mode and UiPath](./library-mode.md) and the [Python API reference](../reference/python.md).
