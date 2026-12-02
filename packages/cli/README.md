# `@taskwright/cli`

Command line interface for local Taskwright development (`init`, `run`, `runs`, `dev`).

## Commands

### `taskwright init [dir]`

Scaffolds a minimal Taskwright project with `package.json`, `taskwright.config.json`, an example workflow (`flows/hello.mjs`), and a passing test (`test/hello.test.mjs`).

```bash
taskwright init my-flows
cd my-flows && npm test
```

### `taskwright run <flow-file> [options]`

Executes a workflow module via `createRuntime({ kernel }).run(flow, input, { runId })` against the local SQLite journal and prints the run ID, status, `model_calls` count, and result.

```bash
taskwright run flows/hello.mjs --input '{"name":"Taskwright"}'
taskwright run flows/hello.mjs --run-id demo-1 --json --events
```

Options:

- `--input, -i <json>` — JSON input object (default `{}`)
- `--input-file <path>` — path to a JSON input file
- `--run-id <id>` — explicit run ID (pass an existing ID to resume)
- `--export <name>` — named export to run (defaults to `default`, `flow`, or `workflow`)
- `--db <path>` — SQLite journal path (default `.taskwright/journal.db`)
- `--json` — print compact JSON output
- `--events` — also output the compact JSONL event stream

### `taskwright runs [run-id] [options]`

Lists runs in the local SQLite journal with status and `model_calls`, or inspects a single run's steps and events.

```bash
taskwright runs
taskwright runs demo-1 --events
taskwright runs --json
```

### `taskwright dev [options]`

Starts the local all-in-one Taskwright runtime in a single process with no external services (SQLite journal + kernel + local HTTP JSON API on `127.0.0.1:4170`).

```bash
taskwright dev --port 4170
```

Endpoints:

- `GET /health` — runtime status and DB path
- `GET /runs` — list runs with status and `eventSummary`
- `GET /runs/:id` — run details, steps, summary, and structured events
- `POST /runs` — run a flow (`{ "flow": "flows/hello.mjs", "input": {}, "runId": "..." }`)
