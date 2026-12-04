import { readFile } from "node:fs/promises";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { DefinedPlugin, PluginFactoryContext, SecretStoreProvider } from "@taskwright/protocol";
import { Decrypter, Encrypter } from "age-encryption";

export interface VaultOptions {
  path: string;
  passphraseEnv: string;
  env?: Readonly<Record<string, string | undefined>>;
}

function isVault(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(value).every(([name, secret]) => name.length > 0 && typeof secret === "string" && secret.length > 0)
  );
}

/** Encrypt a complete vault in memory. Persist only the returned ciphertext. */
export async function encryptVault(values: Record<string, string>, passphrase: string): Promise<Uint8Array> {
  if (!isVault(values)) throw new Error("Invalid vault contents");
  if (!passphrase) throw new Error("Vault passphrase is unavailable");
  const encrypter = new Encrypter();
  encrypter.setPassphrase(passphrase);
  return encrypter.encrypt(JSON.stringify(values));
}

/** Reads the vault on each lookup so atomically replaced vaults are visible to running workers. */
export function createVaultSecretStore(options: VaultOptions): SecretStoreProvider {
  if (
    typeof options.path !== "string" ||
    !options.path ||
    typeof options.passphraseEnv !== "string" ||
    !options.passphraseEnv
  ) {
    throw new Error("Vault path and passphrase environment variable are required");
  }
  const env = options.env ?? process.env;
  return {
    async resolve(name: string): Promise<string> {
      const passphrase = env[options.passphraseEnv];
      if (!passphrase) throw new Error("Vault passphrase is unavailable");
      const ciphertext = await readFile(options.path);
      const decrypter = new Decrypter();
      decrypter.addPassphrase(passphrase);
      let plaintext: string;
      try {
        plaintext = await decrypter.decrypt(ciphertext, "text");
      } catch {
        throw new Error("Unable to decrypt vault");
      }
      let values: unknown;
      try {
        values = JSON.parse(plaintext);
      } catch {
        throw new Error("Invalid vault contents");
      }
      if (!isVault(values)) throw new Error("Invalid vault contents");
      if (!Object.hasOwn(values, name)) throw new Error("Secret not found");
      const value = values[name];
      if (!value) throw new Error("Secret not found");
      return value;
    },
  };
}

export function createVaultSecretsPlugin(options: VaultOptions): DefinedPlugin {
  const store = createVaultSecretStore(options);
  return definePlugin({
    id: "secrets-vault",
    version: "0.1.0",
    provides: {
      secrets: store,
      services: [defineService("secrets", "1.0.0", { resolve: (name: string) => store.resolve(name) })],
    },
  });
}

export function createPlugin(context: PluginFactoryContext<VaultOptions>): DefinedPlugin {
  return createVaultSecretsPlugin({ path: context.options?.path, passphraseEnv: context.options?.passphraseEnv });
}
