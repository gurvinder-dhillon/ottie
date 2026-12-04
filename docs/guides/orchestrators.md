---
title: "Use Taskwright from your orchestrator"
---

<Badge type="info" text="Guide" /> <Badge type="tip" text="PH1-T36" /> <Badge type="info" text="Linked: CAP-22, ADR-006, ADR-007" />

# Use Taskwright from your orchestrator

Teams already run **LangGraph**, **Google ADK**, **Temporal**, **Apache Airflow**, **Vercel Workflow SDK**, or **UiPath**. You do not need to replace your orchestrator to use Taskwright: drop a Taskwright flow (`createRuntime().run()`) or [library mode](./library-mode.md) (`web.open`, `desktop.launch`) straight inside your existing node, tool, activity, task, or step.

All adapters below follow **ADR-006 §11**: they are thin (15–40 lines), keep orchestrator SDKs out of Taskwright core packages, and forward the orchestrator's unit-of-work identity as Taskwright's `trigger` (`{ kind, id }`, ADR-007).

## Library mode or a durable flow?

| When your orchestrator calls Taskwright | Use | Why |
| --- | --- | --- |
| A single UI action where the orchestrator owns retries and idempotency | **Library mode** (`web.open`, `desktop.launch`) | Zero kernel or journal setup; closes the browser/app on exit. |
| A multi-step UI flow or any state-changing submit where a retry must **not** repeat a side effect | **Durable flow** (`createRuntime().run(flow, input, { runId, trigger })`) | Deterministic `runId` lets orchestrator retries resume from the journal instead of double-submitting (ADR-004), and records run identity + traces. |

---

## 1. LangGraph node

Wrap any Taskwright `Workflow` as a `StateGraph` node function with `taskwrightNode`. Pass it straight to `graph.addNode(...)` — `configurable.thread_id` is recorded as `trigger: { kind: "langgraph", id }`:

<<< ../../examples/orchestrators/src/langgraph.ts

```ts
// Inside your LangGraph StateGraph:
graph.addNode(
  "submit_invoice",
  taskwrightNode(submitInvoiceFlow, {
    runtime,
    mapInput: (state) => ({ portal: state.portal, invoice: state.invoice, amount: state.amount }),
    mapOutput: (res) => ({ confirmation: res.confirmation }),
  }),
);
```

---

## 2. Google ADK tool or agent

Expose any Taskwright flow as a typed Google ADK `FunctionTool` with `taskwrightTool` (`sessionId` or `invocationId` becomes `trigger: { kind: "google-adk", id }`):

<<< ../../examples/orchestrators/src/google-adk.ts

For Python ADK agents that want interactive exploration as well as deterministic execution, mount Taskwright's authoring MCP server (`@taskwright/mcp`) directly via ADK's `McpToolset` with `--allow-origin` / `--allow-app` (Threat Model T2).

---

## 3. Temporal activity

Derive Taskwright's `runId` from Temporal's `workflowId` + `activityId` (`Context.current().info` from `@temporalio/activity`). When Temporal retries an activity after a worker crash or timeout, Taskwright **resumes** the same journaled run and skips completed steps — preventing duplicate submissions:

<<< ../../examples/orchestrators/src/temporal.ts

```ts
// Inside your Temporal activities.ts:
import { Context } from "@temporalio/activity";

export const submitInvoice = createTaskwrightActivity(submitInvoiceFlow, {
  runtime,
  getActivityInfo: () => Context.current().info,
});
```

---

## 4. Apache Airflow task

In Python Airflow DAGs (`@task` or a thin operator), call a Taskwright library-mode script (or `taskwright run --json`) as a subprocess. Pass secrets only via `env` (never CLI arguments) and parse the single JSON output line straight into Airflow XCom:

<<< ../../examples/orchestrators/src/airflow_task.py

```python
# Inside your Airflow DAG:
from airflow.decorators import task
from airflow.models import Variable

@task
def submit_invoice(portal_url: str, invoice: str, amount: float, **context):
    return submit_invoice_airflow_task(
        portal_url,
        invoice,
        amount,
        script_path="/opt/taskwright/submit-invoice.mjs",
        dag_id=context["dag"].dag_id,
        dag_run_id=context["run_id"],
        task_id=context["task"].task_id,
        api_secret=Variable.get("PORTAL_API_SECRET"),
    )
```

---

## 5. Vercel Workflow SDK step

Wrap a Taskwright flow inside a `"use step"` function with `createTaskwrightStep`, forwarding `getWorkflowMetadata().workflowRunId` and `getStepMetadata().stepId` into `runId` and `trigger: { kind: "vercel-workflow", id }`:

<<< ../../examples/orchestrators/src/vercel-workflow.ts

```ts
import { getStepMetadata, getWorkflowMetadata } from "@workflow/core";

const runSubmitInvoice = createTaskwrightStep(submitInvoiceFlow, { runtime });

export async function submitInvoiceStep(input: InvoiceInput) {
  "use step";
  return runSubmitInvoice(input, {
    workflowRunId: getWorkflowMetadata().workflowRunId,
    stepId: getStepMetadata().stepId,
  });
}
```

---

## 6. UiPath workflow

UiPath calls Taskwright through **Invoke Power Shell** (or any process-running activity) using the single-JSON-line library-mode script in `packages/sdk-ts/examples/submit-invoice.mjs`, or via `taskwright run ... --json` for durable resume. See the full walkthrough in [Use Taskwright as a library, and from UiPath](./library-mode.md).

---

## What is tested in CI

All six examples run without any external orchestrator server:

| Orchestrator | Adapter / Script | Verified by |
| --- | --- | --- |
| **LangGraph** | `examples/orchestrators/src/langgraph.ts` | `orchestrators.test.ts` (real `@langchain/langgraph` `StateGraph` + `MemorySaver`) + `orchestrators.browser.test.ts` (Chromium in `web-fixtures` CI) |
| **Google ADK** | `examples/orchestrators/src/google-adk.ts` | `orchestrators.test.ts` (real `@google/adk` `FunctionTool` + `ToolContext`) + `orchestrators.browser.test.ts` (Chromium in `web-fixtures` CI) |
| **Temporal** | `examples/orchestrators/src/temporal.ts` | `orchestrators.test.ts` (retry resume + fresh re-run with new `workflowExecution.runId`) + `orchestrators.browser.test.ts` (Chromium retry proves 1 submission) |
| **Apache Airflow** | `examples/orchestrators/src/airflow_task.py` | `examples/orchestrators/tests/test_airflow_task.py` (`ci/python`) + `orchestrators.browser.test.ts` (Python subprocess -> Chromium -> XCom JSON) |
| **Vercel Workflow SDK** | `examples/orchestrators/src/vercel-workflow.ts` | `orchestrators.test.ts` (real `@workflow/core/runtime` local World + `workflowEntrypoint` + `start()`) + `orchestrators.browser.test.ts` (Chromium in `web-fixtures` CI) |
| **UiPath** | `packages/sdk-ts/examples/submit-invoice.mjs` | `packages/sdk-ts/src/library.browser.test.ts` (Chromium in `web-fixtures` CI) |
