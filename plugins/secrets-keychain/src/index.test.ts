import { describe, expect, it, vi } from "vitest";
import type { KeychainCommandRunner, NativeKeychainEntryFactory } from "./index.js";
import {
  KeychainUnavailableError,
  SecretNotFoundError,
  UnsupportedPlatformError,
  buildLinuxSecretToolCommand,
  createKeychainSecretStore,
  createKeychainSecretsPlugin,
  nativeKeyringPackageFor,
  default as plugin,
} from "./index.js";

describe("@taskwright/secrets-keychain", () => {
  it("exports a configured factory with both secrets capabilities", () => {
    expect(plugin.manifest.id).toBe("secrets-keychain");
    expect(plugin.manifest.provides.secrets).toBe(true);
    expect(plugin.manifest.provides.services?.[0]?.name).toBe("secrets");
    expect(createKeychainSecretsPlugin().manifest.id).toBe("secrets-keychain");
  });

  it("exposes the same resolver through both plugin contracts", async () => {
    const configured = createKeychainSecretsPlugin({
      platform: "darwin",
      nativeEntryFactory: () => ({ getPassword: async () => "resolved-value" }),
    });

    await expect(configured.provides.secrets?.resolve("reference")).resolves.toBe("resolved-value");
    const secretsService = configured.provides.services?.[0];
    expect(secretsService).toBeDefined();
    if (!secretsService) {
      throw new Error("secrets service was not registered");
    }
    const resolveSecret = secretsService.implementation.resolve;
    expect(resolveSecret).toBeDefined();
    if (!resolveSecret) {
      throw new Error("secrets service has no resolve method");
    }
    await expect(resolveSecret("reference")).resolves.toBe("resolved-value");
  });

  it("selects only the exact pinned macOS architecture binaries", () => {
    expect(nativeKeyringPackageFor("darwin", "arm64")).toBe("@napi-rs/keyring-darwin-arm64");
    expect(nativeKeyringPackageFor("darwin", "x64")).toBe("@napi-rs/keyring-darwin-x64");
    expect(nativeKeyringPackageFor("linux", "x64")).toBeUndefined();
    expect(() => nativeKeyringPackageFor("win32", "x64")).toThrow(UnsupportedPlatformError);
    expect(() => nativeKeyringPackageFor("darwin", "ia32")).toThrow(UnsupportedPlatformError);
  });

  it("uses the native macOS API and preserves Unicode and trailing newlines exactly", async () => {
    const secretValue = "private-value-é-密碼\n\n";
    const commandRunner = vi.fn<KeychainCommandRunner>(async () => Buffer.from("wrong-cli-output"));
    const nativeEntryFactory = vi.fn<NativeKeychainEntryFactory>(() => ({
      getPassword: async () => secretValue,
    }));
    const store = createKeychainSecretStore({
      platform: "darwin",
      nativeEntryFactory,
      commandRunner,
    });

    await expect(store.resolve("billing/api-token")).resolves.toBe(secretValue);
    expect(nativeEntryFactory).toHaveBeenCalledWith("taskwright", "billing/api-token");
    expect(commandRunner).not.toHaveBeenCalled();
  });

  it("builds Linux Secret Service lookup args and preserves trailing newlines", async () => {
    const secretValue = "private-value\n\n";
    const commands: Parameters<KeychainCommandRunner>[0][] = [];
    const commandRunner: KeychainCommandRunner = async (command) => {
      commands.push(command);
      return Buffer.from(secretValue, "utf8");
    };
    const store = createKeychainSecretStore({
      platform: "linux",
      service: "taskwright",
      commandRunner,
    });

    expect(buildLinuxSecretToolCommand("taskwright", "billing/api-token")).toEqual({
      executable: "secret-tool",
      args: ["lookup", "service", "taskwright", "account", "billing/api-token"],
    });
    await expect(store.resolve("billing/api-token")).resolves.toBe(secretValue);
    expect(commands).toEqual([
      {
        executable: "secret-tool",
        args: ["lookup", "service", "taskwright", "account", "billing/api-token"],
      },
    ]);
    expect(commands[0]?.args).not.toContain(secretValue);
  });

  it("returns a missing-entry error for native keychain misses", async () => {
    const store = createKeychainSecretStore({
      platform: "darwin",
      nativeEntryFactory: (_service, account) => ({
        getPassword: async () => (account === "missing" ? null : ""),
      }),
    });

    await expect(store.resolve("missing")).rejects.toBeInstanceOf(SecretNotFoundError);
    await expect(store.resolve("empty")).rejects.toBeInstanceOf(SecretNotFoundError);
  });

  it("rejects an empty Linux keychain value", async () => {
    const store = createKeychainSecretStore({
      platform: "linux",
      commandRunner: async () => Buffer.alloc(0),
    });

    await expect(store.resolve("empty")).rejects.toBeInstanceOf(SecretNotFoundError);
  });

  it("rejects invalid references without including them in errors", async () => {
    const commandRunner = vi.fn<KeychainCommandRunner>(async () => Buffer.from("not-used"));
    const store = createKeychainSecretStore({ commandRunner });

    await expect(store.resolve("")).rejects.toThrow("Invalid keychain reference or service");
    await expect(store.resolve("bad\u0000name")).rejects.toThrow("Invalid keychain reference or service");
    const linux = createKeychainSecretStore({ platform: "linux", commandRunner });
    await expect(linux.resolve("--help")).rejects.toThrow("Invalid keychain reference or service");
    expect(() => buildLinuxSecretToolCommand("--help", "name")).toThrow("Invalid keychain reference or service");
    expect(commandRunner).not.toHaveBeenCalled();
  });

  it("sanitizes backend failures instead of exposing native errors or stderr", async () => {
    const store = createKeychainSecretStore({
      platform: "darwin",
      nativeEntryFactory: () => {
        throw new Error("native error contains private-value");
      },
    });

    const error = await store.resolve("token").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(KeychainUnavailableError);
    expect((error as Error).message).not.toContain("private-value");
  });

  it("fails explicitly on unsupported platforms without invoking a command", async () => {
    const commandRunner = vi.fn<KeychainCommandRunner>(async () => Buffer.from("not-used"));
    const store = createKeychainSecretStore({ platform: "win32", commandRunner });

    await expect(store.resolve("reference")).rejects.toBeInstanceOf(UnsupportedPlatformError);
    expect(commandRunner).not.toHaveBeenCalled();
  });
});
