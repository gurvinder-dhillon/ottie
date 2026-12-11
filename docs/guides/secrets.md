---
title: "Manage secrets"
---

# Manage secrets

Flows name secrets; plugins provide them. This guide sets up each provider. For what Ottie guarantees, see [Secrets](../concepts/secrets.md).

```ts
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const signIn = step(
  "sign-in",
  async (page: WebPage) => {
    await page.locator("name=Password").fill(secret("PORTAL_PASSWORD")); // a reference: the driver types the value
    await page.locator("role=button[name='Sign in']").click();
    return true;
  },
  { readOnly: true },
);

export default workflow("portal.sign-in", async (input) => signIn(await web.open(input.portal)), {
  input: z.object({ portal: z.string().url() }),
});
```

`secret("NAME")` inside a run is the same reference as `ctx.secrets.ref("NAME")` in the `workflow({ run(ctx) })` form.

## Environment variables (default)

With `@ottie-ai/secrets-env`, `secret("PORTAL_PASSWORD")` reads the variable of that name. A `prefix` keeps environments apart: with `{ "prefix": "DEV_" }` it reads `DEV_PORTAL_PASSWORD`.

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
