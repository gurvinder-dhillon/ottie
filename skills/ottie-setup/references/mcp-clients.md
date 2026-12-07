# Ottie's MCP server in each coding agent

Every config below starts the same server, `npx -y @ottie-ai/mcp@latest`, with an example allow-list. Replace `https://portal.example.com` with the origins the user allows. Add `--allow-app <app>` for desktop apps. Project-level files are best: the allow-list is then reviewed and versioned with the flows.

## Claude Code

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

## Codex

```bash
codex mcp add ottie -- npx -y @ottie-ai/mcp@latest --cwd /path/to/project --allow-origin https://portal.example.com
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.ottie]
command = "npx"
args = ["-y", "@ottie-ai/mcp@latest", "--cwd", "/path/to/project", "--allow-origin", "https://portal.example.com"]
```

## Cursor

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

## VS Code (GitHub Copilot agent mode)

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

## GitHub Copilot CLI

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

## opencode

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

## Gemini CLI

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

## Google Antigravity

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

## pi, and agents without MCP

pi has no MCP by design. Install Ottie's skills (`npx skills add gurvinder-dhillon/ottie`), and the agent works through the CLI instead: `ottie run … --json`, `ottie fix <run-id> --json`, `ottie fix <run-id> --flow <file> --retry`. The CLI has no allow-list, so it runs only the flows the agent wrote. Review them before running them against real systems.
