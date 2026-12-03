# taskwright (Python SDK)

The Taskwright Python SDK (PH1-T01): write durable automation flows in Python, and run them on the Taskwright kernel.

- **The flow's code runs in Python:** step bodies, checks and post-conditions, so pytest, Pydantic and pandas work natively.
- **The kernel journals every step (ADR-004):** a run survives a crash and never repeats a completed step.
- **The kernel drives pages and apps:** web through Playwright, desktop through agent-desktop.
- **Secrets stay in the kernel:** a flow passes `secrets.ref(name)`, the driver types the value, and no secret value ever reaches this process.

```python
from taskwright import Runtime, secrets, workflow


@workflow(id="finance.submit-invoice", version="1.0.0")
def submit_invoice(ctx, invoice):
    page = ctx.web.open(invoice["portal"])

    def submit(_step):
        page.locator("id=invoice-number").fill(invoice["number"])
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        status.wait_for(has_text=invoice["number"])
        return status.text_content()

    return ctx.step("submit", submit, retry="never")


with Runtime(project="acme-finance", cwd="path/to/project") as runtime:
    outcome = runtime.run(submit_invoice, {"portal": "https://portal.example", "number": "INV-1"}, run_id="inv-1")
    print(outcome)  # Completed, Paused or Failed; run it again with the same run_id to resume
```

## The kernel

The SDK starts the kernel as a child process, `taskwright kernel --stdio`, and speaks the kernel protocol to it: JSON-RPC 2.0, one message per line. The kernel loads the project's `taskwright.config.json`, the same plugins `taskwright run` uses.

The SDK looks for the kernel in this order:

1. **`TASKWRIGHT_KERNEL`:** a kernel executable, or the CLI's `bin.js`, which is run with `node`.
2. **A kernel bundled in the wheel.** The platform wheels ship it (G-S03), so `pip install` needs no Node.
3. **`taskwright` on PATH.**

## Status

This is slice 1 of PH1-T01: the sync API, runs and steps, web and desktop targets, locators and secret references. Still to come:

- Pydantic models generated from the protocol schemas, and the async API;
- library mode in Python;
- platform wheels that bundle the kernel;
- the parity test against the TypeScript SDK.

The distribution name on PyPI is still being chosen (PH1-T26).

Licence: Apache-2.0.
