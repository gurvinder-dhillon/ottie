# Python flows

The Python SDK (`pip install ottie` or `uv add ottie`) gives the same guarantees as TypeScript. The flow's code runs in Python, and the Ottie kernel (the CLI, `ottie kernel --stdio`) journals steps, drives pages and apps, and holds secrets. It needs Node.js 22.18+ and the CLI on PATH: `ottie doctor` checks both.

```python
from pydantic import BaseModel
from ottie import Runtime, secrets, workflow


class Invoice(BaseModel):
    portal: str
    number: str
    amount: float


@workflow(id="finance.submit-invoice", input=Invoice)
def submit_invoice(ctx, invoice):  # the validated input, as a dict
    page = ctx.web.open(invoice["portal"])

    def submit(_step):
        page.locator("id=invoice-number").fill(invoice["number"])
        page.locator("id=amount").fill(f"{invoice['amount']:.2f}")
        page.locator("id=api-key").fill(secrets.ref("PORTAL_API_KEY"))
        page.locator("role=button[name='Submit invoice']").click()
        status = page.locator("id=status")
        status.wait_for(has_text=invoice["number"])
        return status.text_content()

    return ctx.step("submit", submit, retry="never", post_condition=lambda status: invoice["number"] in status)


if __name__ == "__main__":
    with Runtime(project="acme-finance") as runtime:
        outcome = runtime.run(
            submit_invoice,
            {"portal": "https://portal.example", "number": "INV-1", "amount": 250},
            run_id="inv-1",  # the same run_id resumes; completed steps are not repeated
        )
        print(outcome)
```

Run it with `python flows/submit_invoice.py` (or `uv run …`). `ottie runs` lists its runs, as it does for TypeScript flows: both use the project's journal.

## Differences from TypeScript

- **Names are snake_case:** `wait_for(has_text=…)`, `text_content()`, `post_condition=`, `read_only=True`, `idempotency_key=`.
- **Step options are keyword arguments** of `ctx.step(name, body, …)`. The body receives a step context, usually ignored (`_step`).
- **Inputs** are validated with a Pydantic model (`@workflow(input=Model)`), and the flow receives them as a dict (what is journaled). Invalid input raises `InputValidationError` before anything is journaled.
- **Async:** use `AsyncRuntime`, `async def` flows and bodies, and `await` every action.
- **Healing:** `runtime.run(flow, data, run_id=…, lockfile=True)`. The lockfile sits next to the flow file (`submit_invoice.py` → `submit_invoice.lock.json`).
- **AI steps:** `ctx.ai.extract("read", input=text, schema=Model)` and `ctx.ai.classify("route", input=text, labels=[…])`.
- **Library mode** (no journal, for scripts and UiPath): `with web.open(url) as page: …`, imported from `ottie`.

Test with pytest: run the flow with a `Runtime` on a temp journal, assert on the outcome, then run it again with the same `run_id` and check it was replayed.
