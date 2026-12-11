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

## `ottie snapshot`

Looks at a web page or desktop app, for a coding agent writing a flow from a shell: the same compact accessibility tree as the [MCP server's `snapshot`](../agents/mcp.md#snapshot), one line per element with a short ref (`e1`, `e2`, …), framed as untrusted data.

```bash
ottie snapshot --url https://portal.example.com/invoices/new
ottie snapshot --app TextEdit --skeleton
ottie snapshot                                  # the same page again, after a `try`
```

It opens only what the project's [allow-list](./configuration.md#authoring) names: `authoring.allowOrigins` and `authoring.allowApps` in `ottie.config.json`. Anything else is refused with `TARGET_NOT_ALLOWED`, before it opens. There is no flag to widen the list.

The page or app stays open for the next command, in a [session](#the-session) of its own.

| Option                 |                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------- |
| `--url <url>`          | an allowed URL: opens it, or navigates the session's page to it                  |
| `--app <app>`          | an allowed desktop app to launch, by name or bundle id, or `java:<jar or launcher>` for a Java app; never one already open |
| `--app-name <name>`    | the app's display name, when `--app` is a bundle id                              |
| `--target <id>`        | a page or app this session opened (default: the last one)                       |
| `--skeleton`           | a shallow outline with the size of each branch, for large screens                |
| `--root-ref <ref>`     | drill into one branch (`e3`) of the last snapshot                                |
| `--max-depth <n>`      | how deep to go                                                                   |
| `--max-nodes <n>`      | at most this many lines (default 400)                                            |
| `--json`               | print `{ targetId, surface, snapshotId, stats, snapshot }`                       |

## `ottie try [target]`

Tries one action on the session's page or app, **without journaling it**: the way to check a selector before writing it into a flow. It really acts, so a click on "Submit" submits. Never use it on a control that submits, saves, sends, pays or deletes: write that step into the flow, and let `ottie run` do it once, journaled, after the user agrees that the target may be changed.

```bash
ottie try --selector id=invoice-number --action fill --value INV-1
ottie try --ref e7 --action read
ottie try --selector id=api-key --action fill --secret PORTAL_API_KEY
```

| Option                                   |                                                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `[target]`                               | a target id from `ottie snapshot` (default: the last one snapshotted)                   |
| `--action <action>`, `-a`                | `click`, `fill`, `type`, `press`, `select`, `check`, `hover`, `focus` or `read`        |
| `--selector <selector>` or `--ref <ref>` | an [Ottie selector](../concepts/targets-and-locators.md), or a ref from the last snapshot |
| `--value <text>`                         | what to fill, type or select                                                            |
| `--secret <name>`                        | fill or type a secret by name: only the driver sees its value, and it is masked in the output |
| `--key <key>`                            | for `press`, such as `Enter` or `Tab`                                                   |
| `--checked <true\|false>`                | for `check` (default `true`)                                                            |
| `--property <property>`                  | for `read`: `text`, `value`, `name` or `checked`                                        |
| `--timeout <ms>`                         | how long to wait for the element                                                        |
| `--json`                                 | print `{ ok, targetId, action, journaled, value, error }`                               |

Exit code: `0` when the action worked, `1` when it failed or was refused.

## `ottie close`

Closes the session: the pages and apps it opened, and the session itself.

| Option   |            |
| -------- | ---------- |
| `--json` | print JSON |

### The session

`ottie snapshot` and `ottie try` are separate commands, but the page has to stay open between them: the refs of one snapshot are what the next `try` points at. So the first of them starts a small background process for the project, which later commands talk to, as `agent-browser` and `@playwright/cli` do.

- **One per project and user.** It talks over a local socket in a private folder (a named pipe on Windows), never a network port, and answers only requests that carry its random token.
- **It follows the config.** When `ottie.config.json` changes, such as a new entry in the allow-list, the session closes and the next command starts a fresh one.
- **It ends on its own.** After 15 minutes without a command (`OTTIE_SESSION_IDLE_MS`), on `ottie close`, or when stopped, it closes every page and app it opened and removes its files.
- **It never journals.** No run, no steps: `ottie run` is what records work.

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

`ottie-mcp` is a separate package: see [MCP server](../agents/mcp.md). Its `snapshot` and `try_step` tools share their code, and the allow-list in `ottie.config.json`, with `ottie snapshot` and `ottie try`.
