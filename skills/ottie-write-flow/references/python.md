# Python flows

The Python SDK (`pip install ottie` or `uv add ottie`) gives the same guarantees as TypeScript. The flow's code runs in Python, and the Ottie kernel (the CLI, `ottie kernel --stdio`) journals steps, drives pages and apps, and holds secrets. It needs Node.js 22.18+ and the CLI on PATH: `ottie doctor` checks both.

```python
import re

from pydantic import BaseModel
from ottie import Runtime, secret, step, web, workflow


class Invoice(BaseModel):
    portal: str
    number: str
    amount: float


# One named step per thing the flow does. State-changing: if interrupted, pause instead of submitting twice.
@step("submit-invoice", retry="never", post_condition=lambda status, _page, invoice: invoice["number"] in status)
def submit_invoice(page, invoice):
    page.locator("id=invoice-number").fill(invoice["number"])
    page.locator("id=amount").fill(f"{invoice['amount']:.2f}")
    page.locator("id=api-key").fill(secret("PORTAL_API_KEY"))  # a reference: the value never reaches Python
    page.locator("role=button[name='Submit invoice']").click()
    status = page.locator("id=status")
    status.wait_for(has_text=invoice["number"])
    return status.text_content()


@step("read-reference", read_only=True)
def read_reference(status):
    return re.sub(r"\s*\(.*\)$", "", status)


@workflow("finance.submit-invoice", input=Invoice)
def submit_invoice_flow(invoice):  # the validated input, as a dict; no ctx
    page = web.open(invoice["portal"])  # traced, and closed when the run ends
    return read_reference(submit_invoice(page, invoice))


if __name__ == "__main__":
    with Runtime(project="acme-finance") as runtime:
        outcome = runtime.run(
            submit_invoice_flow,
            {"portal": "https://portal.example", "number": "INV-1", "amount": 250},
            run_id="inv-1",  # the same run_id resumes; completed steps are not repeated
        )
        print(outcome)
```

Run it with `python flows/submit_invoice.py` (or `uv run …`). `ottie runs` lists its runs, as it does for TypeScript flows: both use the project's journal.

## Differences from TypeScript

- **Names are snake_case:** `wait_for(has_text=…)`, `text_content()`, `post_condition=`, `read_only=True`, `idempotency_key=`.
- **Steps are decorated functions:** `@step("name", check=…, idempotency_key=…, retry="never", read_only=True, post_condition=…)`. Every option that is a function receives the step's arguments (`check(page, invoice)`, `post_condition(result, page, invoice)`). Name a step after what it does: the name is its journal identity.
- **A step called more than once in a run needs `key=`**, e.g. `@step("pay", key=lambda invoice: invoice["id"], idempotency_key=lambda invoice: invoice["id"])` in a loop. Without it the second call fails.
- **Workflows take the id first** and a function of the input only: `@workflow("finance.pay", version="1.0.0", input=Model)`. `web.open`, `desktop.launch` and `secret(name)` find the run on their own; `flow_context()` gives `run_id` and `ai`.
- **A step called outside a run** raises `NotInWorkflowError`. Test step logic as a plain function, or through a `Runtime` run.
- **The older form still works and mixes in:** `@workflow(id="…")` with `def flow(ctx, data)` and `ctx.step("name", body, …)`. Prefer the decorators for new flows.
- **Inputs** are validated with a Pydantic model (`@workflow(input=Model)`), and the flow receives them as a dict (what is journaled). Invalid input raises `InputValidationError` before anything is journaled.
- **Async:** use `AsyncRuntime`, `async def` flows and steps, and `await` every step call and action.
- **Healing:** `runtime.run(flow, data, run_id=…, lockfile=True)`. The lockfile sits next to the flow file (`submit_invoice.py` → `submit_invoice.lock.json`).
- **AI steps:** `flow_context().ai.extract("read", input=text, schema=Model)` and `flow_context().ai.classify("route", input=text, labels=[…])` (`ctx.ai` in the older form).
- **Library mode** (no journal, for scripts and UiPath): `with web.open(url) as page: …`, imported from `ottie`.

Test with pytest: run the flow with a `Runtime` on a temp journal, assert on the outcome, then run it again with the same `run_id` and check it was replayed.
