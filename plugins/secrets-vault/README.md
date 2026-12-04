# @taskwright/secrets-vault

An age-encrypted local secrets provider for Taskwright. It wraps `age-encryption`
0.3.1, including its authenticated encryption and scrypt passphrase derivation;
it implements the ADR-003 capability and ADR-006 service.

Install the package in the project and configure it in `taskwright.config.json`:

```json
{
  "plugins": [
    {
      "package": "@taskwright/secrets-vault",
      "options": { "path": "/private/path/vault.age", "passphraseEnv": "TASKWRIGHT_VAULT_KEY" }
    }
  ]
}
```

Set `TASKWRIGHT_VAULT_KEY` in the worker's environment using your deployment's
secret delivery mechanism, not in the config, command line, shell history,
logs, or source files. Use a high-entropy passphrase; encryption cannot protect
a weak one against offline guessing. Protect the vault file and its containing
directory with OS permissions and keep them outside the repository. A process
with access to the passphrase and vault can decrypt every entry. Environment
variables may also be visible to privileged or same-user processes.

Provisioning is deliberately separate from runtime resolution. In trusted code,
obtain the name/value map and passphrase from a secure source, call
`encryptVault(values, passphrase)`, and persist **only the returned ciphertext**.
For a new vault use an exclusive create with restrictive permissions (for example
Node's `writeFile(path, ciphertext, { flag: "wx", mode: 0o600 })`). Never write
the input map or passphrase to a plaintext temporary file. No provisioning CLI
is provided.

The provider reads and decrypts the file on every resolution; it does not cache
secrets. Each lookup runs age's scrypt derivation, which consumes significant
CPU and memory and blocks the Node.js event loop. To rotate a vault, serialize writers using an external lock and
atomically rename a fully written encrypted file in the same private directory.
The plugin does not coordinate writers or prevent rollback. Protect backups and
coordinate passphrase rotation with workers. Wrong passphrases, corrupt files,
missing entries, and unavailable files fail rather than falling back.

For library mode pass `createVaultSecretStore({ path, passphraseEnv })` as the
`secrets` option to `web.open` or `desktop.launch`. The normal kernel masking
and artifact-scanning safeguards still apply.
