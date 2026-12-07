---
title: "Environment variables"
---

# Environment variables

Ottie itself reads very few. Everything else is configured in [`ottie.config.json`](./configuration.md).

| Variable       | Read by        | Meaning                                                                                                 |
| -------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| `OTTIE_KERNEL` | the Python SDK | the kernel to start: an executable, or the CLI's `bin.js` (run with `node`). Default: `ottie` on `PATH` |

## Your secrets

With `@ottie-ai/secrets-env`, `ctx.secrets.ref("NAME")` reads the variable `NAME`, after the plugin's `prefix` if it has one.

## Variables you name

The vault plugin reads its passphrase from the variable named in its `passphraseEnv` option, such as `OTTIE_VAULT_KEY` in these docs.

## Model providers

AI steps read provider credentials as each provider's SDK expects them: see [AI steps and model providers](../guides/ai-steps.md).
