# Ottie Orchestrator Examples (PH1-T36)

Private example package showing how to call Ottie flows (`createRuntime().run()`) or library mode (`web.open`, `desktop.launch`) from external orchestrators and agent frameworks with thin, zero-dependency adapters (ADR-006 §11):

- **LangGraph** (`src/langgraph.ts`) — `ottieNode` for `StateGraph.addNode(...)`
- **Google ADK** (`src/google-adk.ts`) — `ottieTool` (`FunctionTool` shape)
- **Temporal** (`src/temporal.ts`) — `createOttieActivity` with deterministic `runId` so Temporal retries resume without repeating side effects
- **Apache Airflow** (`src/airflow_task.py`) — Python `@task` / operator helper calling `submit-invoice.mjs` or `ottie run --json` with secrets in `env` and XCom JSON output
- **Vercel Workflow SDK** (`src/vercel-workflow.ts`) — `createOttieStep` for `"use step"` functions
- **UiPath** — covered by `packages/sdk-ts/examples/submit-invoice.mjs` (PH1-T35)

See [docs/guides/orchestrators.md](../../docs/guides/orchestrators.md).

```bash
pnpm --filter orchestrators-example test          # fast unit tests (no server, no browser)
pnpm --filter orchestrators-example test:browser  # real Chromium against fixtures/web/server.mjs
```
