---
title: "Configuration"
---

# Configuration

A project is a folder with `ottie.config.json`. The CLI, `createLocalRuntime`, the Python SDK's kernel and the MCP server read it.

```json
{
  "name": "acme-finance",
  "journal": ".ottie/journal.db",
  "environment": "dev",
  "plugins": ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright"],
  "settings": { "modelCallBudget": 20 },
  "environments": {
    "prod": {
      "journal": "/var/lib/ottie/journal.db",
      "secrets": {
        "package": "@ottie-ai/secrets-vault",
        "options": { "path": "/secure/ottie.vault", "passphraseEnv": "OTTIE_VAULT_KEY" }
      },
      "settings": { "modelCallBudget": 0 }
    }
  }
}
```

## Fields

| Field          | Type   | Meaning                                                       |
| -------------- | ------ | ------------------------------------------------------------- |
| `name`         | string | the project, recorded on every run (default: the folder name) |
| `journal`      | path   | the journal (default `.ottie/journal.db`)                     |
| `environment`  | string | the default environment (default `dev`); `--env` overrides it |
| `plugins`      | array  | the plugins to load                                           |
| `settings`     | object | non-secret settings                                           |
| `environments` | object | named profiles                                                |
| `authoring`    | object | what coding agents may open: the [allow-list](#authoring)     |

## Environment profiles

| Field      | Meaning                                                                   |
| ---------- | ------------------------------------------------------------------------- |
| `journal`  | replaces the journal                                                      |
| `plugins`  | replaces the top-level `plugins`                                          |
| `secrets`  | the secrets plugin for this environment, instead of environment variables |
| `settings` | merged over the top-level `settings`                                      |

## Authoring

What `ottie snapshot` and `ottie try` may open while a coding agent writes a flow, and what the [MCP server](../agents/mcp.md) allows on top of its own flags (Threat Model T2). Default-deny: with no `authoring`, they open nothing.

```json
{
  "authoring": {
    "allowOrigins": ["https://portal.example.com"],
    "allowApps": ["TextEdit"]
  }
}
```

| Field          | Meaning                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `allowOrigins` | web origins, `http` or `https`; the path is ignored                                                           |
| `allowApps`    | desktop apps to launch, by name, bundle id, program or AppUserModelID; never attached to when already open. A Java app takes the `java:` prefix (`java:dist/app.jar`) and the Java driver plugin |

The list is in the project so it is reviewed with the code. An agent should ask before adding to it. A change takes effect at the next command: the [CLI session](./cli.md#the-session) starts again.

## Plugin entries

A plugin is one of:

1. **A package name:** `"@ottie-ai/provider-playwright"`.
2. **A package with options:** `{ "package": "…", "options": { … }, "checksum": "…" }`.
3. **A pinned entry**, for plugins that must be exact, including ones run as a separate process:

| Field      | Meaning                                                    |
| ---------- | ---------------------------------------------------------- |
| `id`       | the plugin's id                                            |
| `version`  | its version                                                |
| `checksum` | `sha256:` and 64 hex characters                            |
| `host`     | `in-process` or `stdio`                                    |
| `entry`    | the module or executable                                   |
| `args`     | arguments for a stdio plugin                               |
| `env`      | environment variables for a stdio plugin (not for secrets) |

## Settings

| Setting           | Meaning                                                                |
| ----------------- | ---------------------------------------------------------------------- |
| `modelCallBudget` | the most AI model calls one run may make (default 50; `0` allows none) |

Other keys are kept for plugins and your own tools.

## Secrets

The file is refused if an option or setting looks like a literal secret (a key such as `password`, `token` or `apiKey` holding a string). Use a reference, `{ "$secret": "NAME" }`, or a [secrets plugin](../guides/secrets.md).
