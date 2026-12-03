# Taskwright Orchestrator Examples (PH1-T36)

Private example package showing how to call Taskwright flows (`createRuntime().run()`) or library mode (`web.open`, `desktop.launch`) from external orchestrators and agent frameworks with thin, zero-dependency adapters (ADR-006 §11):

- **LangGraph** (`src/langgraph.ts`) — `taskwrightNode` for `StateGraph.addNode(...)`
- **Google ADK** (`src/google-adk.ts`) — `taskwrightTool` (`FunctionTool` shape)
- **Temporal** (`src/temporal.ts`) — `createTaskwrightActivity` with deterministic `runId` so Temporal retries resume without repeating side effects
- **Apache Airflow** (`src/airflow_task.py`) — Python `@task` / operator helper calling `submit-invoice.mjs` or `taskwright run --json` with secrets in `env` and XCom JSON output
- **Vercel Workflow SDK** (`src/vercel-workflow.ts`) — `createTaskwrightStep` for `"use step"` functions
- **UiPath** — covered by `packages/sdk-ts/examples/submit-invoice.mjs` (PH1-T35)

See [docs/guides/orchestrators.md](../../docs/guides/orchestrators.md).

```bash
pnpm --filter orchestrators-example test          # fast unit tests (no server, no browser)
pnpm --filter orchestrators-example test:browser  # real Chromium against fixtures/web/server.mjs
```
