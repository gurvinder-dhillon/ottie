import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretMasker, TaskwrightKernel } from "@taskwright/core";
import { Encrypter } from "age-encryption";
import { createPlugin, createVaultSecretStore, createVaultSecretsPlugin, encryptVault } from "./index.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function vault() {
  const dir = await mkdtemp(join(tmpdir(), "tw-vault-"));
  dirs.push(dir);
  return join(dir, "vault.age");
}

async function encryptFixture(plaintext: string, passphrase: string): Promise<Uint8Array> {
  const encrypter = new Encrypter();
  // Edge-case fixtures use less work; the production round-trip verifies the default separately.
  encrypter.setScryptWorkFactor(12);
  encrypter.setPassphrase(passphrase);
  return encrypter.encrypt(plaintext);
}

describe("encrypted vault", { timeout: 120_000 }, () => {
  it("resolves via the kernel and never persists plaintext in the vault or masked artifacts", async () => {
    const path = await vault();
    const secret = "tw-vault-secret-928426";
    const password = "tw-vault-passphrase-348172";
    const encrypted = await encryptVault({ LOGIN: secret }, password);
    expect(Buffer.from(encrypted).toString("latin1")).toMatch(/\n-> scrypt [A-Za-z0-9+/]+ 18\n/);
    await writeFile(path, encrypted, { mode: 0o600, flag: "wx" });
    const masker = new SecretMasker();
    masker.register(secret);
    masker.register(password);
    masker.assertNoLeaks({ vault: await readFile(path) });
    const kernel = new TaskwrightKernel();
    await kernel.registerPlugin(
      createVaultSecretsPlugin({ path, passphraseEnv: "VAULT_KEY", env: { VAULT_KEY: password } }),
    );
    try {
      expect(await kernel.createDriverSecretResolver().resolve("LOGIN")).toBe(secret);
      masker.assertNoLeaks({ vault: await readFile(path), log: kernel.masker.maskString(secret) });
      expect(kernel.masker.maskString(secret)).toBe("[REDACTED]");
    } finally {
      await kernel.dispose();
    }
  });

  it("rejects incorrect keys, damaged ciphertext, missing names and missing passphrases without leaking values", async () => {
    const path = await vault();
    const secret = "tw-vault-secret-774829";
    const encrypted = await encryptFixture(JSON.stringify({ LOGIN: secret }), "right-passphrase");
    await writeFile(path, encrypted);
    const store = createVaultSecretStore({ path, passphraseEnv: "KEY", env: { KEY: "right-passphrase" } });
    await expect(store.resolve("missing")).rejects.toThrow("Secret not found");
    await expect(createVaultSecretStore({ path, passphraseEnv: "KEY", env: {} }).resolve("LOGIN")).rejects.toThrow(
      "Vault passphrase is unavailable",
    );
    await expect(
      createVaultSecretStore({ path, passphraseEnv: "KEY", env: { KEY: "wrong-passphrase" } }).resolve("LOGIN"),
    ).rejects.toThrow("Unable to decrypt vault");
    encrypted[encrypted.length - 1] = (encrypted[encrypted.length - 1] ?? 0) ^ 1;
    await writeFile(path, encrypted);
    await expect(store.resolve("LOGIN")).rejects.toThrow("Unable to decrypt vault");
  });

  it("reads a replaced encrypted file on each resolution and rejects empty values", async () => {
    const path = await vault();
    await writeFile(path, await encryptFixture(JSON.stringify({ LOGIN: "first" }), "passphrase"));
    const store = createVaultSecretStore({ path, passphraseEnv: "KEY", env: { KEY: "passphrase" } });
    expect(await store.resolve("LOGIN")).toBe("first");
    const next = `${path}.next`;
    await writeFile(next, await encryptFixture(JSON.stringify({ LOGIN: "second" }), "passphrase"), { mode: 0o600 });
    await promisify(execFile)(process.execPath, [
      "-e",
      "require('node:fs').renameSync(process.argv[1], process.argv[2])",
      next,
      path,
    ]);
    expect(await store.resolve("LOGIN")).toBe("second");
    await expect(encryptVault({ LOGIN: "" }, "passphrase")).rejects.toThrow("Invalid vault contents");
  });

  it("rejects malformed or non-object decrypted data", async () => {
    const path = await vault();
    await writeFile(path, await encryptFixture('{"LOGIN":null}', "passphrase"));
    const store = createVaultSecretStore({ path, passphraseEnv: "KEY", env: { KEY: "passphrase" } });
    await expect(store.resolve("LOGIN")).rejects.toThrow("Invalid vault contents");
  });

  it("loads the configured plugin with the passphrase from the process environment", async () => {
    const path = await vault();
    await writeFile(path, await encryptFixture(JSON.stringify({ LOGIN: "configured-value" }), "passphrase"));
    vi.stubEnv("TASKWRIGHT_TEST_VAULT_KEY", "passphrase");
    try {
      const plugin = createPlugin({
        options: { path, passphraseEnv: "TASKWRIGHT_TEST_VAULT_KEY" },
        secretResolver: {
          resolve: async () => {
            throw new Error("unexpected resolution");
          },
        },
      });
      expect(plugin.manifest.provides.secrets).toBe(true);
      expect(plugin.manifest.provides.services?.[0]?.name).toBe("secrets");
      expect(await plugin.provides.secrets?.resolve("LOGIN")).toBe("configured-value");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
