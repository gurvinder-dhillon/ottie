# `@taskwright/cli`

Command line interface for local Taskwright development (`init`, `run`, `runs`, `trace`, `fix`, `test`, `doctor`, `dev`), and the kernel the Python SDK runs on (`kernel --stdio`). See the [Install guide](../../docs/guides/install.md).

## Commands

### `taskwright init [dir]`

Scaffolds a minimal Taskwright project with `package.json`, `taskwright.config.json`, an example workflow (`flows/hello.mjs`), and a passing test (`test/hello.test.mjs`).

```bash
taskwright init my-flows
cd my-flows && npm test
```

### `taskwright doctor [--json]`

Checks the machine and the project, and prints the exact fix for anything missing: Node.js 22.13 or later (required), the project's `taskwright.config.json` and its plugins (loaded against a scratch journal; nothing is written), the web driver and whether headless Chromium starts, the desktop driver and, on macOS, the Accessibility and Screen Recording permissions, and the Python SDK. It exits with 1 only when a required check fails.

```bash
taskwright doctor
taskwright doctor --json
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
- `--run-id <id>` — explicit run ID (pass an existing ID to resume). New runs get an id that is unique across machines.
- `--env <name>` — environment profile selected from `environments` in `taskwright.config.json` (and recorded on the run; default: config `environment` or `dev`)
- `--export <name>` — named export to run (defaults to `default`, `flow`, or `workflow`)
- `--db <path>` — SQLite journal path (default `.taskwright/journal.db`)
- `--json` — print compact JSON output
- `--events` — also output the compact JSONL event stream
- `--update-lockfile` — local development only: record selector fingerprints and write accepted heals to the flow's lockfile (`flows/x.mjs` → `flows/x.lock.json`, ADR-005). Without it, the lockfile is only read. Broken selectors still heal in steps with a `postCondition`, and the heals are recorded in the run's events, never written.
- `--trace` — write a trace bundle to `.taskwright/traces/<run id>/`, next to the journal. `--json` reports its path as `trace`. See [Trace Bundle Format](../../docs/reference/trace-bundle.md).

### `taskwright runs [run-id] [options]`

Lists runs in the local SQLite journal with their status, project, environment and `model_calls`, inspects a single run's identity, steps and events, or exports runs, steps, and events to JSON or RFC-4180 CSV (PH1-T24).

```bash
taskwright runs
taskwright runs --env prod --flow invoice-sync --status failed
taskwright runs --project acme-finance --since 2026-04-01T00:00:00Z --until 2026-04-08T00:00:00Z --limit 50 --json
taskwright runs --project acme-finance --csv            # runs CSV
taskwright runs --project acme-finance --csv --steps    # steps CSV across matched runs
taskwright runs --project acme-finance --csv --events   # events CSV across matched runs
taskwright runs demo-1 --events
taskwright runs --parent demo-1     # child runs started by demo-1 with ctx.callFlow
```

Every run records its identity (ADR-007): the project (`name` in `taskwright.config.json`, or the folder name), the environment, the flow id and version, the trigger (`cli` here, `dev` from `taskwright dev`) and the worker.

### `taskwright kernel --stdio`

Runs the kernel as a server for SDK clients in other languages, starting with the Python SDK (PH1-T01), which starts it for you.

- **The protocol:** JSON-RPC 2.0, one message per line on stdin and stdout (the kernel protocol in `@taskwright/protocol`).
- **Who does what:** the client runs the flow's own code and the kernel journals each step. The kernel drives pages and apps through the project's configured plugins.
- **Secrets:** the client sends `{ "$secret": name }`, and secret values never leave the kernel; everything it sends back is masked.
- **Shutdown:** when stdin closes, every page and app is closed.
- **`--library`:** no project configuration. It uses environment secrets, loads the web and desktop drivers on first use, and keeps a temporary journal that is removed on exit. The Python SDK's `web.open` and `desktop.launch` use it.

### `taskwright trace <run-id> [--open]`

Writes or refreshes the trace viewer of a run recorded with `--trace`, prints its path, and with `--open` opens it in the default browser. The viewer shows steps, screenshots, tree diffs, heals, actions with code lines, and network side by side. See [Trace Bundle Format](../../docs/reference/trace-bundle.md).

### `taskwright fix <run-id> [options]`

Helps a person or coding agent repair a failed run (PH1-T11). From the journal and the run's trace bundle (`taskwright run --trace`), it reports:

- the failed step and action;
- the flow's `file:line:column` that called the action;
- the failing screen, rebuilt from the trace;
- the elements the broken selector most likely meant, with suggested selectors. These are ranked by the lockfile fingerprint and healing rungs 1 and 2, and include candidates healing refused, such as one in a step without a `postCondition`.

```bash
taskwright fix run_01J… --flow flows/invoice.mjs --json   # diagnosis, for a coding agent
taskwright fix run_01J… --flow flows/invoice.mjs --retry  # after patching the flow: same run id and input; completed steps replay
taskwright fix run_01J… --flow flows/invoice.mjs --apply-heals  # write the heals the run accepted into the lockfile working copy
```

`--apply-heals` is the only way a production run's heals reach the lockfile. It writes them to your working copy, for review as a normal git diff (ADR-005 §7). A flow file edited between runs is reloaded. Modules the flow imports are cached until the process restarts.

### `taskwright test [options]`

Runs flows like code in CI (PH1-T16, CAP-27) in two modes:

1. **Against recorded snapshots** (no browser or desktop app launched): pass `--snapshot <file.json | trace-dir>` to replay a flow deterministically against a recorded `UiNode` tree, a multi-screen JSON sequence (`{ "screens": [...] }`), or a trace bundle recorded with `taskwright run --trace`.
2. **Against fixture apps** (test suites): pass one or more test files or directories to run them via Vitest from the nearest package root (used by the ten reference automations in `examples/reference/`).

```bash
taskwright test flows/invoice.mjs --snapshot fixtures/portal.snapshot.json --input '{"invoice":"INV-1"}' --expect '{"ok":true}' --json
taskwright test examples/reference/invoice-entry/ts/flow.test.ts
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

## Environment profiles (`taskwright.config.json`)

Define named environments in `taskwright.config.json` (ADR-007 §2.5, PH1-T25) so the same flow runs on a laptop with `.env` secrets and in production with a vault, without code changes:

```json
{
  "name": "acme-finance",
  "environment": "dev",
  "plugins": ["@taskwright/provider-playwright"],
  "environments": {
    "dev": {
      "secrets": { "package": "@taskwright/secrets-env", "options": { "prefix": "DEV_" } },
      "settings": { "portalUrl": "http://127.0.0.1:4100" }
    },
    "prod": {
      "journal": ".taskwright/prod.db",
      "secrets": "@acme/secrets-vault",
      "settings": { "portalUrl": "https://portal.acme.example" }
    }
  }
}
```

Select a profile with `taskwright run flows/invoice.mjs --env prod`. Configuration must never contain literal secret values (Threat Model T1); use `{ "$secret": "NAME" }` references or a secrets plugin instead.
