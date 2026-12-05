---
title: "Run in production"
---

# Run in production

Ottie is pre-alpha: interfaces may change between releases, and there is no hosted service. This is how to run flows reliably on your own machines.

## Environments

Keep one flow and several profiles in `ottie.config.json`, and select with `--env`:

```json
{
  "name": "acme-finance",
  "environment": "dev",
  "plugins": ["@ottie-ai/provider-playwright"],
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

`modelCallBudget: 0` guarantees a production run makes no model call.

## Run ids make retries safe

Give each unit of work its own run id, derived from the work itself, such as the invoice number:

```bash
ottie run flows/pay-invoice.ts --env prod --run-id pay-INV-1001 --input '{"invoice":"INV-1001"}' --json
```

If a scheduler retries, the same id resumes the run: completed steps are not repeated, and an interrupted payment pauses for a person. Without `--run-id`, every call is a new run, and a retry can pay twice.

## Protect the journal

The journal is the record of what already happened. Keep it on a local disk that survives restarts and redeployments (not a network share), and back it up. A fresh container with an empty journal does not know what was already done.

## Schedule and orchestrate

Ottie has no scheduler. Use cron, your CI, or an orchestrator: see [Use from your orchestrator](./orchestrators.md) for LangGraph, Google ADK, Temporal, Airflow, Vercel Workflow and UiPath.

## Watch it

```bash
ottie runs --env prod --status paused --json
ottie runs --env prod --status failed --since 2026-12-01 --csv
```

`@ottie-ai/trace-otel` sends runs and metrics (failed and paused runs, duration, model calls and cost) to your OpenTelemetry backend. Alert on paused runs: they wait for a person. Resolving one is described in [Debug and repair](./debugging.md#paused-runs).

## Check the machine

```bash
ottie doctor --json
```

It exits with 1 when a required check fails, so a deployment can gate on it. Desktop flows need a logged-in macOS session with the Accessibility permission.

## Security checklist

- Secrets come from a vault or your platform's secret store, never from the repository or flow inputs.
- Run the worker as its own user, with access to only what its flows need.
- Plugins are trusted code: pin versions, and use the `checksum` field.
- Traces and journals hold business data (secrets are masked): protect and expire them like logs.
- Read the [threat model](../architecture/threat-model.md).
