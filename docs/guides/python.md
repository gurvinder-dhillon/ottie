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

```python
from pydantic import BaseModel
from ottie import Runtime, secrets, workflow


class Invoice(BaseModel):
    portal: str
    number: str


@workflow(id="finance.submit-invoice", input=Invoice)
def submit_invoice(ctx, invoice):  # the validated input, as a dict
    page = ctx.web.open(invoice["portal"])

    def submit(_step):
        page.locator("id=invoice-number").fill(invoice["number"])
        page.locator("id=api-key").fill(secrets.ref("PORTAL_API_KEY"))
        page.locator("role=button[name='Submit invoice']").click()
        status = page.locator("id=status")
        status.wait_for(has_text=invoice["number"])
        return status.text_content()

    return ctx.step("submit", submit, retry="never", post_condition=lambda status: invoice["number"] in status)


if __name__ == "__main__":
    with Runtime(project="acme-finance") as runtime:
        print(runtime.run(submit_invoice, {"portal": "https://portal.example", "number": "INV-1"}, run_id="inv-1"))
```

`run` returns `Completed`, `Paused` or `Failed`. Running the same `run_id` again resumes.

## Differences from TypeScript

- Names are `snake_case`; step options are keyword arguments (`read_only`, `idempotency_key`, `retry`, `check`, `post_condition`).
- The input is validated with Pydantic and reaches the flow as a dict.
- Async code uses `AsyncRuntime`, `async def` flows and step bodies, and `await` on every action.
- Resolving a paused run is done from TypeScript today.

## Library mode

Drive a page or app from any script, with no journal:

```python
from ottie import secrets, web

with web.open("https://portal.example.com") as page:
    page.locator("name=Password").fill(secrets.ref("PORTAL_PASSWORD"))
```

See [Library mode and UiPath](./library-mode.md) and the [Python API reference](../reference/python.md).
