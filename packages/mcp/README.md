# @taskwright/mcp

Taskwright's authoring MCP server, which coding agents (Claude Code, Cursor, Codex, …) use to write automations. Its tools are:

- **`snapshot`**: a compact accessibility snapshot with short refs, of a web page or a desktop app it launched. It can return a skeleton and drill into one branch, for large trees.
- **`try_step`**: tries one action on a target, without journaling it.
- **`run`**: runs a flow through the durable runtime, and returns the outcome, the summary (including `model_calls`) and the events.

```bash
taskwright-mcp --cwd my-project --allow-origin http://127.0.0.1:3000 --allow-app com.example.ERP
```

The server is a thin wrapper over the official `@modelcontextprotocol/sdk` (`McpServer` + `StdioServerTransport`) and is default-deny (Threat Model T2): it opens only origins and apps on the session allow-list, and launches apps rather than attaching to open ones. Plugins (drivers, secrets) come from `<cwd>/taskwright.config.json`. The helpers `formatCompactSnapshot` and `resolveShortRef` are exported too.

Licence: Apache-2.0.
