---
title: "Plugins and configuration"
---

# Plugins and configuration

Everything that is not the core runtime is a **plugin**: drivers, secret stores, activity packs, model providers, exporters. A project lists the ones it uses in `ottie.config.json`.

## `ottie.config.json`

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
      "plugins": [
        "@ottie-ai/provider-playwright",
        { "package": "@ottie-ai/secrets-vault", "options": { "path": "/secure/ottie.vault", "passphraseEnv": "OTTIE_VAULT_KEY" } }
      ],
      "settings": { "modelCallBudget": 0 }
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `name` | the project, recorded on every run (default: the folder name) |
| `journal` | where runs are kept |
| `environment` | the default environment (`--env` overrides it) |
| `plugins` | package names, or `{ "package", "options", "checksum" }` |
| `settings` | non-secret settings, such as `modelCallBudget` |
| `environments` | profiles: each can replace the journal, the plugins and the settings |

Secrets are never written in this file: an option that needs one takes `{ "$secret": "NAME" }`, and a literal secret value makes Ottie refuse the file.

## Plugin kinds

| Kind | Packages |
| --- | --- |
| Drivers | `@ottie-ai/provider-playwright` (web), `@ottie-ai/provider-agent-desktop` (desktop apps) |
| Secrets | `@ottie-ai/secrets-env`, `@ottie-ai/secrets-vault`, `@ottie-ai/secrets-keychain` |
| Model providers, for AI steps | `@ottie-ai/llm-ai-sdk` (Anthropic, OpenAI, Google, Bedrock, Azure, Ollama and more), `@ottie-ai/llm-agent-cli` (your coding agent's CLI, for local development) |
| Activity packs | see below |
| Exporters | `@ottie-ai/trace-otel` (OpenTelemetry) |

### Activity packs

Activity packs add typed, business-level steps:

- **`@ottie-ai/pack-openapi`:** typed API calls from an OpenAPI spec, for when a system has an API.
- **`@ottie-ai/pack-documents`** with **`@ottie-ai/documents-liteparse`:** parse PDFs and Office files.
- **`@ottie-ai/pack-excel`:** read and write spreadsheets.
- **`@ottie-ai/pack-email`:** IMAP, SMTP and Microsoft Graph.

## Your own plugins

A plugin is a package, or a single file in `.ottie/plugins/`, that exports `definePlugin({ id, provides })`. Plugins can add drivers, secret stores and services, or guard actions with `beforeAction`, `afterAction` and `onTargetNotFound` hooks (for example, refusing any transfer above a limit). Plugins in Python and other languages run as a separate process over stdio. Plugins are trusted code: install only what you trust.

`npm create ottie@latest -- pack my-pack` scaffolds an activity pack, and `npm create ottie@latest -- driver-plugin my-driver` a driver.

## Next

- [AI steps and model providers](../guides/ai-steps.md)
- [Use from your orchestrator](../guides/orchestrators.md)
