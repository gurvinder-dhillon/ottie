---
title: "Manage secrets"
---

# Manage secrets

Flows name secrets; plugins provide them. This guide sets up each provider. For what Ottie guarantees, see [Secrets](../concepts/secrets.md).

```ts
import { workflow, z } from "@ottie-ai/sdk";

export default workflow({
  id: "portal.sign-in",
  input: z.object({ portal: z.string().url() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "sign-in",
      async () => {
        await page.locator("name=Password").fill(ctx.secrets.ref("PORTAL_PASSWORD"));
        await page.locator("role=button[name='Sign in']").click();
        return true;
      },
      { readOnly: true },
    );
  },
});
```

## Environment variables (default)

With `@ottie-ai/secrets-env`, `ctx.secrets.ref("PORTAL_PASSWORD")` reads the variable of that name. A `prefix` keeps environments apart: with `{ "prefix": "DEV_" }` it reads `DEV_PORTAL_PASSWORD`.

```json
{
  "plugins": [{ "package": "@ottie-ai/secrets-env", "options": { "prefix": "DEV_" } }, "@ottie-ai/provider-playwright"]
}
```

In CI and containers, set the variables from the platform's secret store.

## Encrypted file (vault)

`@ottie-ai/secrets-vault` reads an [age](https://age-encryption.org)-encrypted file, unlocked by a passphrase from the environment:

```json
{
  "plugins": [
    {
      "package": "@ottie-ai/secrets-vault",
      "options": { "path": "/secure/ottie.vault", "passphraseEnv": "OTTIE_VAULT_KEY" }
    },
    "@ottie-ai/provider-playwright"
  ]
}
```

There is no command to create the vault yet. Write it from trusted code with `encryptVault(values, passphrase)`, store only the ciphertext it returns, with `0600` permissions, and keep it outside the repository. See the [package guide](https://github.com/gurvinder-dhillon/ottie/tree/main/plugins/secrets-vault).

## OS keychain (experimental)

`@ottie-ai/secrets-keychain` reads the macOS Keychain, or Secret Service on Linux; Windows is not supported yet. Store each secret as a generic password with service `ottie` and the secret's name as the account.

## One per environment

Use [environment profiles](../concepts/plugins-and-configuration.md) so the same flow reads from variables on a laptop and from a vault in production:

```json
{
  "plugins": ["@ottie-ai/provider-playwright"],
  "environments": {
    "dev": { "secrets": "@ottie-ai/secrets-env" },
    "prod": {
      "secrets": {
        "package": "@ottie-ai/secrets-vault",
        "options": { "path": "/secure/ottie.vault", "passphraseEnv": "OTTIE_VAULT_KEY" }
      }
    }
  }
}
```

```bash
ottie run flows/sign-in.ts --env prod --input '{"portal":"https://portal.example.com"}'
```
