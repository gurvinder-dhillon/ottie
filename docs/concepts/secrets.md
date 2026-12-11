---
title: "Secrets"
---

# Secrets

A flow never holds a secret's value. It holds a **reference**, and the driver resolves and types the value at the moment of use.

```ts
await page.locator("id=api-key").fill(secret("PORTAL_API_KEY")); // or ctx.secrets.ref("PORTAL_API_KEY")
```

```python
page.locator("id=api-key").fill(secrets.ref("PORTAL_API_KEY"))
```

## What Ottie guarantees

- **Not in your code:** the flow only names the secret.
- **Not in anything recorded:** every value a secret resolved to is masked in errors, logs, the journal, run events, traces and screenshots (a field that received a secret is painted over).
- **Not in the Python process:** with the Python SDK, the kernel resolves and types secrets; the value never crosses into Python.
- **Not in AI steps:** inputs to AI steps (`ai.extract`, `ai.classify`) are masked before they reach a model.
- **Not on the command line:** drivers pass secrets to helper processes on stdin, never as arguments other users of the machine could see.

## Where secrets come from

Secrets are a plugin, chosen per environment in `ottie.config.json`:

| Plugin | Reads from | Good for |
| --- | --- | --- |
| `@ottie-ai/secrets-env` (default) | environment variables | local development, CI, containers |
| `@ottie-ai/secrets-vault` | an encrypted file (age), unlocked by a passphrase from the environment | a single worker without a secrets manager |
| `@ottie-ai/secrets-keychain` | the macOS Keychain, or Secret Service on Linux | a developer machine |

```json
{
  "plugins": [
    { "package": "@ottie-ai/secrets-vault", "options": { "path": "/secure/ottie.vault", "passphraseEnv": "OTTIE_VAULT_KEY" } }
  ]
}
```

A configuration file that holds a literal secret value instead of a `{ "$secret": "NAME" }` reference is refused.

## Next

- [Plugins and configuration](./plugins-and-configuration.md): environments and profiles.
