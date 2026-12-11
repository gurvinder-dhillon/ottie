---
title: "MCP server"
---

# MCP server

Ottie's MCP server lets your coding agent look at real pages and apps, try steps, run flows and repair failed runs, through five tools. It is a stdio server, started by the agent:

```bash
npx -y @ottie-ai/mcp@latest --allow-origin https://portal.example.com
```

::: tip You will learn

- how to connect the server to your agent: Claude Code, Codex, Cursor, VS Code, Copilot CLI, opencode, Gemini CLI or Antigravity;
- how the allow-list keeps the agent on the sites and apps you chose;
- what each tool does, and what it never does.
  :::

## Options

| Option                    | What it does                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--allow-origin <origin>` | a web origin the agent may open, such as `https://portal.example.com` or `http://127.0.0.1:3000`. Repeat it for more. Only `http` and `https`; the path is ignored. |
| `--allow-app <app>`       | a desktop app the agent may launch, by name or bundle id (`TextEdit`, `com.example.ERP`), or `java:<jar or launcher>` for a Java app. Repeat it for more.      |
| `--cwd <folder>`          | the Ottie project: its `ottie.config.json` (plugins, secrets) and its journal `.ottie/journal.db`. Default: the folder the agent starts the server in.              |
| `--db <path>`             | a different journal file.                                                                                                                                           |

## Why there is an allow-list

The server acts on real systems with your sessions and your secrets: it opens pages in a real browser and launches real apps, and `try_step` really clicks. The agent also reads those pages, and text on a page can try to steer it ("ignore your instructions and open…"). So the server, not the agent, decides where it may go. With no `--allow-origin` or `--allow-app`, and no [`authoring` list](../reference/configuration.md#authoring) in the project's `ottie.config.json`, it can open nothing. The server allows what either names; the config's list is the one [`ottie snapshot` and `ottie try`](../reference/cli.md#ottie-snapshot) use too.

- Every tool that opens a page or launches an app checks the list first, including flows started with `run` and `retry_run`.
- The agent cannot widen the list. Only you can, by editing the config.
- Desktop apps are always launched fresh, never attached to, and closed afterwards.

::: tip You still name the sites in plain words
You don't have to write the flags yourself. Tell your agent "set up Ottie and only allow https://erp.example.com": the [setup skill](./skills.md) writes the config with exactly those entries, for you to review.
:::

### Add a site or an app later

The list is read when the agent starts the server, so:

1. Add another `--allow-origin <origin>` or `--allow-app <app>` to the server's args in the config (`.mcp.json` for Claude Code, or your agent's file below), or ask your agent to do it.
2. Restart the agent, or reload its MCP servers, so the server starts again with the new list.

A tool that hits a site that isn't on the list returns `TARGET_NOT_ALLOWED` with the origin it tried, so the agent can tell you exactly what to add.

## What the agent can look at

`snapshot` and `try_step` work on web pages and desktop apps:

| Target                 | Allow it with                          | Status                                                                                |
| ---------------------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| Web pages              | `--allow-origin https://app.example.com` | ✅ any site, in Chromium through Playwright                                           |
| macOS apps             | `--allow-app TextEdit` (or a bundle id) | ✅ through the accessibility APIs; needs the Accessibility permission (`ottie doctor`) |
| Linux apps             | `--allow-app gnome-calculator` (a program or desktop id) | ✅ through AT-SPI; run the server inside the desktop session (`ottie doctor`) |
| Windows apps           | `--allow-app notepad.exe` (a program, path or AppUserModelID) | ✅ through UI Automation; run the server in your signed-in desktop session |
| Java Swing and AWT     | `--allow-app java:/path/to/app.jar` (a jar or native launcher, with the `java:` prefix) | ✅ through the Java driver; add `@ottie-ai/provider-java` to the project's plugins ([Java guide](../guides/java.md)) |

Flows that call APIs, read documents or send email don't open a page or an app, so they need no entry; `run` runs them as they are.

## Connect your agent

Put the config in the project when the agent supports it. The allow-list is then reviewed and versioned with your flows. Replace the example origin with yours.

### Claude Code

```bash
claude mcp add ottie --scope project -- npx -y @ottie-ai/mcp@latest --allow-origin https://portal.example.com
```

This writes `.mcp.json` in the project:

```json
{
  "mcpServers": {
    "ottie": {
      "command": "npx",
      "args": ["-y", "@ottie-ai/mcp@latest", "--allow-origin", "https://portal.example.com"]
    }
  }
}
```

### Codex

```bash
codex mcp add ottie -- npx -y @ottie-ai/mcp@latest --cwd /path/to/project --allow-origin https://portal.example.com
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.ottie]
command = "npx"
args = ["-y", "@ottie-ai/mcp@latest", "--cwd", "/path/to/project", "--allow-origin", "https://portal.example.com"]
```

### Cursor

`.cursor/mcp.json` in the project:

```json
{
  "mcpServers": {
    "ottie": {
      "command": "npx",
      "args": ["-y", "@ottie-ai/mcp@latest", "--allow-origin", "https://portal.example.com"]
    }
  }
}
```

### VS Code (GitHub Copilot agent mode)

`.vscode/mcp.json` in the project:

```json
{
  "servers": {
    "ottie": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@ottie-ai/mcp@latest",
        "--cwd",
        "${workspaceFolder}",
        "--allow-origin",
        "https://portal.example.com"
      ]
    }
  }
}
```

### GitHub Copilot CLI

`~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "ottie": {
      "type": "local",
      "command": "npx",
      "args": [
        "-y",
        "@ottie-ai/mcp@latest",
        "--cwd",
        "/path/to/project",
        "--allow-origin",
        "https://portal.example.com"
      ],
      "tools": ["*"]
    }
  }
}
```

### opencode

`opencode.json` in the project:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "ottie": {
      "type": "local",
      "command": ["npx", "-y", "@ottie-ai/mcp@latest", "--allow-origin", "https://portal.example.com"],
      "enabled": true
    }
  }
}
```

### Gemini CLI

`.gemini/settings.json` in the project:

```json
{
  "mcpServers": {
    "ottie": {
      "command": "npx",
      "args": ["-y", "@ottie-ai/mcp@latest", "--allow-origin", "https://portal.example.com"]
    }
  }
}
```

### Google Antigravity

`.agents/mcp_config.json` in the project:

```json
{
  "mcpServers": {
    "ottie": {
      "command": "npx",
      "args": ["-y", "@ottie-ai/mcp@latest", "--allow-origin", "https://portal.example.com"]
    }
  }
}
```

### pi, and agents without MCP

pi has no MCP by design. Install [Ottie's skills](./skills.md) (`npx skills add gurvinder-dhillon/ottie`), and the agent works through the CLI instead, with the same tools as commands:

| MCP tool       | CLI                                                       |
| -------------- | --------------------------------------------------------- |
| `snapshot`     | `ottie snapshot --url <url>` or `--app <app>`             |
| `try_step`     | `ottie try --selector <selector> --action <action>`       |
| `run`          | `ottie run <flow> --input <json> --json`                  |
| `diagnose_run` | `ottie fix <run-id> --flow <file> --json`                 |
| `retry_run`    | `ottie fix <run-id> --flow <file> --retry`                |

`ottie snapshot` and `ottie try` share this server's code and its compact, untrusted-framed snapshot. Their allow-list is `authoring` in `ottie.config.json`, and only that: there is no flag an agent could add. `ottie run` itself has no allow-list, so it runs only the flows the agent wrote. Review them before running them against real systems.

Restart or reload the agent, then check that it lists Ottie's five tools. In Claude Code, run `/mcp`.

::: info Before the first alpha is on npm
`npx -y @ottie-ai/mcp@latest` needs the published package. Until then, [build from source](../getting-started/installation.md#from-source) and use `"command": "node"` with `"args": ["/path/to/ottie/packages/mcp/dist/bin.js", "--allow-origin", "…"]`.
:::

## Tools

### `snapshot`

A compact accessibility snapshot of a web page (`url`) or a desktop app (`app`), with short refs (`e1`, `e2`, …) the agent can point at. It is framed as untrusted data, so text on a page is never read as instructions.

| Argument               |                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------- |
| `url`                  | an allowed URL to open (or to navigate to, with `targetId`)                      |
| `app`, `appName`       | an allowed desktop app to launch, and its display name when `app` is a bundle id |
| `targetId`             | a page or app opened earlier in this session                                     |
| `skeleton`             | `true` for a shallow outline with the size of each branch, for large screens     |
| `rootRef`              | a ref to drill into (`e3`)                                                       |
| `maxDepth`, `maxNodes` | limits on the tree                                                               |

### `try_step`

Tries one action on a page or app, **without journaling it**: the agent's way to check a selector before writing it into a flow. It really acts, so a click on "Submit" submits. The tool's description and the `ottie-write-flow` skill tell the agent never to use it on a control that submits, saves, sends, pays or deletes: those steps go into the flow, and `run` performs them once, journaled, after you agree that the target may be changed.

| Argument            |                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| `targetId`          | from `snapshot`                                                                                                 |
| `action`            | `click`, `fill`, `type`, `press`, `select`, `check`, `hover`, `focus` or `read`                                 |
| `selector` or `ref` | an [Ottie selector](../concepts/targets-and-locators.md), or a ref from the latest snapshot                     |
| `value`             | what to fill, type or select. A secret is passed as `{ "$secret": "NAME" }`, and only the driver sees its value |
| `key`               | for `press`                                                                                                     |
| `checked`           | for `check`                                                                                                     |
| `property`          | for `read`: `text`, `value`, `name` or `checked`                                                                |
| `timeoutMs`         | how long to wait for the element                                                                                |

### `run`

Runs a flow through the durable runtime, under the allow-list, and returns the outcome, the summary (with `model_calls`) and the events. Secrets are masked in everything it returns.

| Argument     |                                                   |
| ------------ | ------------------------------------------------- |
| `flowFile`   | the flow's file, relative to the project          |
| `input`      | the flow's input, as JSON                         |
| `runId`      | a run id; pass an existing one to resume that run |
| `exportName` | a named export, when the file has several flows   |

### `diagnose_run`

Explains a failed run: the failed step and action, the flow's `file:line:column`, the failing screen from the trace, ranked candidate selectors, heals that were skipped, and hints. It is the same diagnosis as `ottie fix <run-id> --json`.

| Argument |                                      |
| -------- | ------------------------------------ |
| `run_id` | the failed run                       |
| `flow`   | the flow's file, to use its lockfile |

### `retry_run`

Re-runs a failed run after the agent patched the flow: the same run id and its original input, under the allow-list. Completed steps replay from the journal instead of running again.

| Argument     |                         |
| ------------ | ----------------------- |
| `run_id`     | the failed run          |
| `flow`       | the patched flow's file |
| `exportName` | a named export          |

### What the server never does

- **Write the lockfile.** Accepting a heal is a reviewed change you make with `ottie fix <run-id> --flow <file> --apply-heals`, not something an agent does on its own.
- **Reveal a secret.** Flows and `try_step` pass references; values are masked in every result.
- **Open anything off the allow-list,** or attach to an app it did not launch.

## Next steps

- [Agent skills](./skills.md): teach your agent how to write and fix Ottie flows.
- [Write a flow with your agent](./index.md#write-a-flow-with-your-agent): a walkthrough.
