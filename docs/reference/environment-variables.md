---
title: "Environment variables"
---

# Environment variables

Ottie itself reads very few. Everything else is configured in [`ottie.config.json`](./configuration.md).

| Variable       | Read by        | Meaning                                                                                                 |
| -------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| `OTTIE_KERNEL` | the Python SDK | the kernel to start: an executable, or the CLI's `bin.js` (run with `node`). Default: `ottie` on `PATH` |
| `OTTIE_SESSION_IDLE_MS` | `ottie snapshot` and `ottie try` | how long their [session](./cli.md#the-session) stays open with no command, in milliseconds. Default `900000` (15 minutes) |
| `OTTIE_JAVA_AGENT_TOKEN` | the Java agent, inside an app Ottie launched | set by Ottie, not by you: the one-time token the agent presents when it connects back. It is in the app's environment rather than its command line, so other users cannot see it in the process list |

## Your secrets

With `@ottie-ai/secrets-env`, `secret("NAME")` (or `ctx.secrets.ref("NAME")`) reads the variable `NAME`, after the plugin's `prefix` if it has one.

## Variables you name

The vault plugin reads its passphrase from the variable named in its `passphraseEnv` option, such as `OTTIE_VAULT_KEY` in these docs.

## Model providers

AI steps read provider credentials as each provider's SDK expects them: see [AI steps and model providers](../guides/ai-steps.md).
