import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { createKeychainSecretStore, nativeKeyringPackageFor, SecretNotFoundError } from "./index.js";

describe.runIf(process.platform === "darwin" && process.env.TASKWRIGHT_TEST_KEYCHAIN === "1")(
  "disposable macOS keychain entry",
  () => {
    it("resolves and removes a uniquely named item", async () => {
      const packageName = nativeKeyringPackageFor(process.platform, process.arch);
      if (!packageName) throw new Error("No macOS keychain binding");
      const require = createRequire(import.meta.url);
      const binding: {
        AsyncEntry: new (
          service: string,
          account: string,
        ) => {
          getPassword(): Promise<string | null>;
          setPassword(value: string): Promise<void>;
          deletePassword(): Promise<boolean>;
        };
      } = require(packageName);
      const id = randomUUID();
      const service = `taskwright-test-${id}`;
      const account = `taskwright-test-${id}`;
      const secret = `${randomBytes(32).toString("base64")}é\n`;
      const entry = new binding.AsyncEntry(service, account);
      if ((await entry.getPassword()) !== null) throw new Error("Disposable entry already exists");
      let written = false;

      async function cleanup(): Promise<void> {
        try {
          const deleted = await entry.deletePassword();
          if (written && !deleted) throw new Error("Disposable entry was not deleted");
          if ((await entry.getPassword()) !== null) throw new Error("Disposable entry remains");
        } catch {
          throw new Error(`Keychain cleanup failed for service ${service}, account ${account}`);
        }
      }

      try {
        await entry.setPassword(secret);
        written = true;
        const store = createKeychainSecretStore({ service });
        if ((await store.resolve(account)) !== secret) throw new Error("Keychain value did not round-trip");
      } catch {
        throw new Error("Disposable keychain set or lookup failed");
      } finally {
        await cleanup();
      }

      const store = createKeychainSecretStore({ service });
      await expect(store.resolve(account)).rejects.toBeInstanceOf(SecretNotFoundError);
    }, 60_000);
  },
);
