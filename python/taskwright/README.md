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

## Healing

`runtime.run(flow, data, run_id=..., lockfile=True)` heals broken selectors from the flow's lockfile, as the TypeScript SDK does (ADR-005).

- **Where the lockfile is:** next to the flow's file (`invoice.py` → `invoice.lock.json`), or wherever `Lockfile(flow_path=...)` says.
- **How it heals:** rung 1 tries the fingerprint's other clues; rung 2 compares the page structure with the last good layout. There is no model call.
- **When a heal counts:** it is used only in steps with a `post_condition`, and accepted only when that check passes.
- **Writes:** a run never writes the lockfile. `Lockfile(update=True)`, for local development, records fingerprints and writes accepted heals.

The Phase 1 exit suite runs the same mutated pages through both SDKs, and checks that they heal the same way (parity).

## AI steps

`ctx.ai.extract` and `ctx.ai.classify` make one model call each, through the project's model provider (`@taskwright/llm-ai-sdk`, or `@taskwright/llm-agent-cli` for local development). The answer is validated with Pydantic:

```python
class Invoice(BaseModel):
    number: str
    total: float


invoice = ctx.ai.extract("read-invoice", input=email_text, schema=Invoice, min_confidence=0.8)
print(invoice.data.number, invoice.confidence)  # invoice.data is an Invoice
route = ctx.ai.classify("route", input=email_text, labels=["invoice", "complaint", "other"])
```

- **In the kernel:** the call happens there, which keeps the provider's key, masks the input, and limits the run to `modelCallBudget` calls.
- **Journaled:** each step is journaled, so a resumed run never pays for the call again.
- **Counted:** each call is a `model.called` event with its tokens.

See the guide [AI steps and model providers](../../docs/guides/ai-steps.md).

## Library mode

Drive one page or app from any Python code, with no runtime, journal or project. Each one gets a private kernel, which stops when you leave the `with` block:

```python
from taskwright import secrets, web

with web.open("https://portal.example/invoices/new") as page:
    page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
    page.locator("role=button[name='Submit Invoice']").click()
```

`desktop.launch(app)` works the same way, and `web.open_async` and `desktop.launch_async` are the asyncio versions. Nothing is journaled, so use `workflow` and `Runtime` when a call must survive a crash. For a UiPath example (Invoke Python Method or Invoke Process), see `examples/submit_invoice.py` and the guide "Use Taskwright as a library, and from UiPath".

## Async

The same flows run on asyncio with `AsyncRuntime`. Flows and step bodies are `async def`, and actions are awaited:

```python
from taskwright import AsyncRuntime, workflow


@workflow(id="finance.submit-invoice")
async def submit_invoice(ctx, invoice):
    page = await ctx.web.open(invoice["portal"])

    async def submit(_step):
        await page.locator("id=invoice-number").fill(invoice["number"])
        return await page.locator("id=submission-status").text_content()

    return await ctx.step("submit", submit, retry="never")


async with AsyncRuntime(project="acme-finance") as runtime:
    outcome = await runtime.run(submit_invoice, {"portal": url, "number": "INV-1"}, run_id="inv-1")
```

Both APIs share one run loop: it is written once, and `Runtime` drives it without an event loop. Async code passed to `Runtime` is refused with a clear message.

## Inputs and protocol models

- **Inputs:** `@workflow(input=MyModel)` validates and normalises the input with a Pydantic model, then journals it as JSON. Invalid input raises `InputValidationError` before anything is journaled.
- **Protocol models:** `RunEvent`, `RunIdentity`, `ActionRequest` and the kernel's replies are Pydantic models **generated from the protocol's JSON Schemas** (`src/taskwright/_protocol.py`), so they cannot drift from the TypeScript contracts.
- **JSON values stay exact:** step results and inputs are plain Python values (an integer stays an integer).

Regenerate the models after changing a contract:

```bash
pnpm --filter @taskwright/protocol generate:schemas
uv run python python/taskwright/scripts/generate_protocol.py          # --check: fail if out of date (a test runs it)
```

## The kernel

The SDK starts the kernel as a child process, `taskwright kernel --stdio`, and speaks the kernel protocol to it: JSON-RPC 2.0, one message per line. The kernel loads the project's `taskwright.config.json`, the same plugins `taskwright run` uses.

The SDK looks for the kernel in this order:

1. **`TASKWRIGHT_KERNEL`:** a kernel executable, or the CLI's `bin.js`, which is run with `node`.
2. **`taskwright` on PATH:** the CLI installed from npm.

So the SDK needs Node.js 22.13 or later and the CLI (ADR-001, amended 2026-12-03); the wheel does not bundle them:

```bash
npm install -g @taskwright/cli @taskwright/provider-playwright
taskwright doctor
```

If neither is found, `Runtime()`, `web.open()` and `desktop.launch()` raise `KernelNotFoundError` with these steps. See the [Install guide](../../docs/guides/install.md) for manual, offline and from-source installs.

## Status

Done so far:

- the sync and async APIs;
- runs and steps;
- web and desktop targets, locators and secret references;
- Pydantic inputs, and protocol models generated from the JSON Schemas;
- library mode;
- healing, with parity against the TypeScript SDK;
- AI steps (`ctx.ai.extract`, `ctx.ai.classify`) with Pydantic models.

Still to come: a one-line install script (PH1-T43).

The distribution name on PyPI is still being chosen (PH1-T26).

Licence: Apache-2.0.
