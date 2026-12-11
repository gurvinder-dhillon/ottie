# @ottie-ai/mcp

Ottie's authoring MCP server, which coding agents (Claude Code, Cursor, Codex, …) use to write and repair automations. Its tools are:

- **`snapshot`**: a compact accessibility snapshot with short refs, of a web page or a desktop app it launched. It can return a skeleton and drill into one branch, for large trees.
- **`try_step`**: tries one action on a target, without journaling it.
- **`run`**: runs a flow through the durable runtime, under the same allow-list, and returns the outcome, the summary (including `model_calls`) and the events.
- **`diagnose_run`**: diagnoses a failed run (reusing `diagnoseRun` from `ottie fix --json`): failed step and action, flow `file:line:column`, failing screen from the trace, ranked candidate selectors, skipped heals, and hints (PH1-T39).
- **`retry_run`**: re-runs a failed run with the same run ID and its original journaled input after patching the flow, enforced under the server's default-deny target allow-list (completed steps replay from the journal) (PH1-T39).

Applying heals to the lockfile stays a human-reviewed CLI step (`ottie fix --apply-heals`, ADR-005 §7) and is deliberately not exposed by this server.

```bash
ottie-mcp --cwd my-project --allow-origin http://127.0.0.1:3000 --allow-app com.example.ERP
```

The server is a thin wrapper over the official `@modelcontextprotocol/sdk` (`McpServer` + `StdioServerTransport`) and is default-deny (Threat Model T2): it opens only origins and apps on the session allow-list, and launches apps rather than attaching to open ones. Plugins (drivers, secrets) come from `<cwd>/ottie.config.json`, and so does more of the allow-list: the server also allows what its `authoring` section lists (`allowOrigins`, `allowApps`). `snapshot` and `try_step` are thin wrappers around the `AuthoringSession` in the `ottie` package, shared with the CLI's `ottie snapshot` and `ottie try`. The helpers `formatCompactSnapshot` and `resolveShortRef` are exported too.

Setup for each coding agent (Claude Code, Codex, Cursor, VS Code, Copilot CLI, opencode, Gemini CLI, Antigravity): [MCP server](../../docs/agents/mcp.md).

Licence: Apache-2.0.
