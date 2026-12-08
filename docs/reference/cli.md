---
title: "CLI"
---

# CLI

```bash
ottie <command> [options]
```

`ottie --help` lists the commands. `ottie --version` prints the version. Paths are relative to the current folder, which holds the project's `ottie.config.json`.

## `ottie init [dir]`

Creates a project: configuration, an example flow with a demo page, and tests. See the [Quickstart](../getting-started/quickstart.md).

| Option    |                                    |
| --------- | ---------------------------------- |
| `--force` | overwrite files that already exist |

## `ottie run <flow-file>`

Runs a flow, or resumes a run.

| Option                 |                                                                    |
| ---------------------- | ------------------------------------------------------------------ |
| `--input <json>`, `-i` | the flow's input (default `{}`)                                    |
| `--input-file <path>`  | read the input from a JSON file                                    |
| `--run-id <id>`        | the run's id; an existing one resumes that run                     |
| `--env <name>`         | the environment profile                                            |
| `--export <name>`      | the named export to run (default: `default`, `flow` or `workflow`) |
| `--db <path>`          | the journal file (default `.ottie/journal.db`)                     |
| `--trace`              | write a trace bundle next to the journal                           |
| `--update-lockfile`    | development only: record selector fingerprints and accepted heals  |
| `--json`               | print one JSON object                                              |
| `--events`             | also print the run's events                                        |

Exit code: `0` completed, `2` paused, `1` failed.

## `ottie runs [run-id]`

Lists runs, or shows one.

| Option                                                                 |                                                         |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `--project <name>`, `--env <name>`, `--flow <id>`, `--status <status>` | filter the list                                         |
| `--parent <run-id>`                                                    | child runs of a run                                     |
| `--since <iso>`, `--until <iso>`                                       | by time, such as `2026-12-01` or `2026-12-01T09:00:00Z` |
| `--limit <n>`                                                          | at most this many                                       |
| `--steps`, `--events`                                                  | show steps, or events                                   |
| `--json`, `--csv`                                                      | output format                                           |
| `--db <path>`                                                          | the journal file                                        |

## `ottie trace <run-id>`

Writes the viewer for a run recorded with `--trace`, and prints its path.

| Option        |                        |
| ------------- | ---------------------- |
| `--open`      | open it in the browser |
| `--db <path>` | the journal file       |

## `ottie fix <run-id>`

Explains a failed run, and helps repair it. See [Debug and repair](../guides/debugging.md).

| Option                  |                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `--flow <file>`         | the flow the run used (needed by `--retry` and `--apply-heals`)                         |
| `--retry`               | run the same run id and input again with the patched flow                               |
| `--apply-heals`         | write the heals the run accepted into the lockfile, for review                          |
| `--confirm-not-done`    | a paused run: a person checked, and the paused step did not happen, so it may run again |
| `--confirm-done <json>` | a paused run: a person checked, and the paused step happened; record this result        |
| `--json`                | print the diagnosis as JSON                                                             |
| `--db <path>`           | the journal file                                                                        |

The two `--confirm` options record what a person found in the target system, so use them only after someone has looked. Add `--retry` to continue the run straight away.

## `ottie test`

Two forms:

```bash
ottie test <flow-file> --snapshot <path>     # replay a flow against recorded screens
ottie test [test-file-or-dir ...]            # run test files with Vitest (install it in the project)
```

| Option                                           |                                                |
| ------------------------------------------------ | ---------------------------------------------- |
| `--snapshot <path>`, `-s`                        | a snapshot JSON file, or a trace bundle folder |
| `--input <json>`, `-i`, or `--input-file <path>` | the flow's input                               |
| `--export <name>`                                | the named export                               |
| `--expect <json>`                                | the expected result                            |
| `--json`                                         | print JSON                                     |

## `ottie doctor`

Checks Node.js, the project, drivers, browsers, permissions and the Python SDK, and prints a fix for each problem. Exits `1` when a required check fails.

| Option      |                                                        |
| ----------- | ------------------------------------------------------ |
| `--json`    | print JSON                                             |
| `--offline` | skip the one network check (Node.js security releases) |

## `ottie dev`

A local runtime with an HTTP API, for development. It has no authentication: keep it on `127.0.0.1`.

| Option                |                         |
| --------------------- | ----------------------- |
| `--port <port>`, `-p` | default `4170`          |
| `--host <host>`       | default `127.0.0.1`     |
| `--env <name>`        | the environment profile |
| `--db <path>`         | the journal file        |

`GET /health`, `GET /runs`, `GET /runs/:id`, and `POST /runs` with `{ "flow": "flows/hello.mjs", "input": {}, "runId": "…" }`.

## `ottie kernel`

The kernel that SDKs in other languages talk to; the Python SDK starts it for you.

| Option        |                                               |
| ------------- | --------------------------------------------- |
| `--stdio`     | required: JSON-RPC 2.0 on stdin and stdout    |
| `--db <path>` | the journal file                              |
| `--library`   | no project configuration, a temporary journal |

## The MCP server

`ottie-mcp` is a separate package: see [MCP server](../agents/mcp.md).
