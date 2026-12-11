# `ottie`

Command line interface for local Ottie development (`init`, `run`, `runs`, `trace`, `fix`, `test`, `doctor`, `dev`), and the kernel the Python SDK runs on (`kernel --stdio`). See the [Install guide](../../docs/getting-started/installation.md).

## Commands

### `ottie init [dir]`

Creates an Ottie project:

- `ottie.config.json`, the plugins flows run with;
- an example flow on the SDK, `flows/submit-invoice.ts`, that fills and submits a bundled demo page (`demo/invoice.html`) with a secret reference and a post-condition, plus its input `inputs/invoice.json`;
- tests that prove a replay does not submit twice;
- `flows/hello.mjs`, the smallest flow, with no browser;
- `package.json`, `tsconfig.json` and a README.

It refuses to overwrite existing files unless given `--force`. The [Quickstart](../../docs/getting-started/quickstart.md) walks through it.

```bash
ottie init my-flows
cd my-flows && npm install && npx playwright install chromium
PORTAL_API_KEY=demo-key npm start
npm test
```

### `ottie doctor [--json]`

Checks the machine and the project, and prints the exact fix for anything missing: Node.js 22.18 or later (required), the project's `ottie.config.json` and its plugins (loaded against a scratch journal; nothing is written), the web driver and whether headless Chromium starts, the desktop driver and, on macOS, the Accessibility and Screen Recording permissions, and the Python SDK. It exits with 1 only when a required check fails.

```bash
ottie doctor
ottie doctor --json
```

### `ottie run <flow-file> [options]`

Executes a workflow module via `createRuntime({ kernel }).run(flow, input, { runId })` against the local SQLite journal and prints the run ID, status, `model_calls` count, and result.

```bash
ottie run flows/hello.mjs --input '{"name":"Ottie"}'
ottie run flows/hello.mjs --run-id demo-1 --json --events
```

Options:

- `--input, -i <json>` — JSON input object (default `{}`)
- `--input-file <path>` — path to a JSON input file
- `--run-id <id>` — explicit run ID (pass an existing ID to resume). New runs get an id that is unique across machines.
- `--env <name>` — environment profile selected from `environments` in `ottie.config.json` (and recorded on the run; default: config `environment` or `dev`)
- `--export <name>` — named export to run (defaults to `default`, `flow`, or `workflow`)
- `--db <path>` — SQLite journal path (default `.ottie/journal.db`)
- `--json` — print compact JSON output
- `--events` — also output the compact JSONL event stream
- `--update-lockfile` — local development only: record selector fingerprints and write accepted heals to the flow's lockfile (`flows/x.mjs` → `flows/x.lock.json`, ADR-005). Without it, the lockfile is only read. Broken selectors still heal in steps with a `postCondition`, and the heals are recorded in the run's events, never written.
- `--trace` — write a trace bundle to `.ottie/traces/<run id>/`, next to the journal. `--json` reports its path as `trace`. See [Trace Bundle Format](../../docs/reference/trace-bundle.md).

### `ottie runs [run-id] [options]`

Lists runs in the local SQLite journal with their status, project, environment and `model_calls`, inspects a single run's identity, steps and events, or exports runs, steps, and events to JSON or RFC-4180 CSV (PH1-T24).

```bash
ottie runs
ottie runs --env prod --flow invoice-sync --status failed
ottie runs --project acme-finance --since 2026-04-01T00:00:00Z --until 2026-04-08T00:00:00Z --limit 50 --json
ottie runs --project acme-finance --csv            # runs CSV
ottie runs --project acme-finance --csv --steps    # steps CSV across matched runs
ottie runs --project acme-finance --csv --events   # events CSV across matched runs
ottie runs demo-1 --events
ottie runs --parent demo-1     # child runs started by demo-1 with ctx.callFlow
```

Every run records its identity (ADR-007): the project (`name` in `ottie.config.json`, or the folder name), the environment, the flow id and version, the trigger (`cli` here, `dev` from `ottie dev`) and the worker.

### `ottie kernel --stdio`

Runs the kernel as a server for SDK clients in other languages, starting with the Python SDK (PH1-T01), which starts it for you.

- **The protocol:** JSON-RPC 2.0, one message per line on stdin and stdout (the kernel protocol in `@ottie-ai/protocol`).
- **Who does what:** the client runs the flow's own code and the kernel journals each step. The kernel drives pages and apps through the project's configured plugins.
- **Secrets:** the client sends `{ "$secret": name }`, and secret values never leave the kernel; everything it sends back is masked.
- **Shutdown:** when stdin closes, every page and app is closed.
- **`--library`:** no project configuration. It uses environment secrets, loads the web and desktop drivers on first use, and keeps a temporary journal that is removed on exit. The Python SDK's `web.open` and `desktop.launch` use it.

### `ottie trace <run-id> [--open]`

Writes or refreshes the trace viewer of a run recorded with `--trace`, prints its path, and with `--open` opens it in the default browser. The viewer shows steps, screenshots, tree diffs, heals, actions with code lines, and network side by side. See [Trace Bundle Format](../../docs/reference/trace-bundle.md).

### `ottie fix <run-id> [options]`

Helps a person or coding agent repair a failed run (PH1-T11). From the journal and the run's trace bundle (`ottie run --trace`), it reports:

- the failed step and action;
- the flow's `file:line:column` that called the action;
- the failing screen, rebuilt from the trace;
- the elements the broken selector most likely meant, with suggested selectors. These are ranked by the lockfile fingerprint and healing rungs 1 and 2, and include candidates healing refused, such as one in a step without a `postCondition`.

```bash
ottie fix run_01J… --flow flows/invoice.mjs --json   # diagnosis, for a coding agent
ottie fix run_01J… --flow flows/invoice.mjs --retry  # after patching the flow: same run id and input; completed steps replay
ottie fix run_01J… --flow flows/invoice.mjs --apply-heals  # write the heals the run accepted into the lockfile working copy
```

`--apply-heals` is the only way a production run's heals reach the lockfile. It writes them to your working copy, for review as a normal git diff (ADR-005 §7). A flow file edited between runs is reloaded. Modules the flow imports are cached until the process restarts.

### `ottie test [options]`

Runs flows like code in CI (PH1-T16, CAP-27) in two modes:

1. **Against recorded snapshots** (no browser or desktop app launched): pass `--snapshot <file.json | trace-dir>` to replay a flow deterministically against a recorded `UiNode` tree, a multi-screen JSON sequence (`{ "screens": [...] }`), or a trace bundle recorded with `ottie run --trace`.
2. **Against fixture apps** (test suites): pass one or more test files or directories to run them via Vitest from the nearest package root (used by the ten reference automations in `examples/reference/`).

```bash
ottie test flows/invoice.mjs --snapshot fixtures/portal.snapshot.json --input '{"invoice":"INV-1"}' --expect '{"ok":true}' --json
ottie test examples/reference/invoice-entry/ts/flow.test.ts
```

### `ottie dev [options]`

Starts the local all-in-one Ottie runtime in a single process with no external services (SQLite journal + kernel + local HTTP JSON API on `127.0.0.1:4170`).

```bash
ottie dev --port 4170
```

Endpoints:

- `GET /health` — runtime status and DB path
- `GET /runs` — list runs with status and `eventSummary`
- `GET /runs/:id` — run details, steps, summary, and structured events
- `POST /runs` — run a flow (`{ "flow": "flows/hello.mjs", "input": {}, "runId": "..." }`)

### `ottie snapshot`, `ottie try`, `ottie close`

The MCP server's `snapshot` and `try_step`, as commands, for coding agents without MCP (#225). They share the MCP server's code: the same compact, untrusted-framed snapshot with short refs, and the same default-deny allow-list, read only from `authoring` in `ottie.config.json`.

```bash
ottie snapshot --url https://portal.example.com/invoices/new
ottie try --selector id=invoice-number --action fill --value INV-1
ottie try --ref e7 --action read
ottie close
```

The page stays open between commands in a per-project background session (a Unix socket in a private folder, or a named pipe, with a per-session token; never a port). It restarts when `ottie.config.json` changes and ends after 15 minutes idle (`OTTIE_SESSION_IDLE_MS`). `ottie try` is not journaled and really acts: never use it on a control that submits, saves, sends, pays or deletes.

## Environment profiles (`ottie.config.json`)

Define named environments in `ottie.config.json` (ADR-007 §2.5, PH1-T25) so the same flow runs on a laptop with `.env` secrets and in production with a vault, without code changes:

```json
{
  "name": "acme-finance",
  "environment": "dev",
  "plugins": ["@ottie-ai/provider-playwright"],
  "environments": {
    "dev": {
      "secrets": { "package": "@ottie-ai/secrets-env", "options": { "prefix": "DEV_" } },
      "settings": { "portalUrl": "http://127.0.0.1:4100" }
    },
    "prod": {
      "journal": ".ottie/prod.db",
      "secrets": "@acme/secrets-vault",
      "settings": { "portalUrl": "https://portal.acme.example" }
    }
  }
}
```

Select a profile with `ottie run flows/invoice.mjs --env prod`. Configuration must never contain literal secret values (Threat Model T1); use `{ "$secret": "NAME" }` references or a secrets plugin instead.
