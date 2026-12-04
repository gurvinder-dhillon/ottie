import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { DefinedPlugin, PluginFactoryContext, SecretStoreProvider } from "@taskwright/protocol";

const MAX_SECRET_BYTES = 1024 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;

export interface KeychainCommand {
  executable: string;
  args: string[];
}

export type KeychainCommandRunner = (command: KeychainCommand) => Promise<Uint8Array>;

export interface NativeKeychainEntry {
  getPassword(): Promise<string | null>;
}

export type NativeKeychainEntryFactory = (
  service: string,
  account: string,
) => NativeKeychainEntry | Promise<NativeKeychainEntry>;

export interface KeychainSecretStoreOptions {
  /** Service namespace used for all keychain items. Defaults to `taskwright`. */
  service?: string;
  /** Injected by tests to inspect command construction without accessing an OS keychain. */
  commandRunner?: KeychainCommandRunner;
  /** Injected by tests to inspect native results without accessing an OS keychain. */
  nativeEntryFactory?: NativeKeychainEntryFactory;
  /** Test seam for exercising platform command construction on another host. */
  platform?: NodeJS.Platform;
}

export class InvalidSecretReferenceError extends Error {
  constructor() {
    super("Invalid keychain reference or service");
    this.name = "InvalidSecretReferenceError";
  }
}

export class SecretNotFoundError extends Error {
  constructor() {
    super("Keychain entry was not found");
    this.name = "SecretNotFoundError";
  }
}

export class UnsupportedPlatformError extends Error {
  constructor() {
    super("The keychain plugin supports only macOS and Linux");
    this.name = "UnsupportedPlatformError";
  }
}

class KeychainCommandExecutionError extends Error {
  constructor() {
    super("OS keychain command failed");
    this.name = "KeychainCommandExecutionError";
  }
}

export class KeychainUnavailableError extends Error {
  constructor() {
    super("The OS keychain is unavailable or inaccessible");
    this.name = "KeychainUnavailableError";
  }
}

function isValidIdentifier(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");
}

export function buildLinuxSecretToolCommand(service: string, account: string): KeychainCommand {
  if (
    !isValidIdentifier(service) ||
    !isValidIdentifier(account) ||
    service.startsWith("-") ||
    account.startsWith("-")
  ) {
    throw new InvalidSecretReferenceError();
  }

  return {
    executable: "secret-tool",
    args: ["lookup", "service", service, "account", account],
  };
}

export function nativeKeyringPackageFor(platform: NodeJS.Platform, arch: string): string | undefined {
  if (platform !== "darwin") {
    if (platform === "linux") {
      return undefined;
    }
    throw new UnsupportedPlatformError();
  }

  if (arch === "arm64") {
    return "@napi-rs/keyring-darwin-arm64";
  }
  if (arch === "x64") {
    return "@napi-rs/keyring-darwin-x64";
  }
  throw new UnsupportedPlatformError();
}

interface NativeKeyringModule {
  AsyncEntry: new (service: string, account: string) => NativeKeychainEntry;
}

async function createMacNativeEntry(service: string, account: string): Promise<NativeKeychainEntry> {
  const packageName = nativeKeyringPackageFor(process.platform, process.arch);
  if (!packageName) {
    throw new UnsupportedPlatformError();
  }
  const require = createRequire(import.meta.url);
  const nativeModule = require(packageName) as NativeKeyringModule;
  return new nativeModule.AsyncEntry(service, account);
}

/** Executes one argv-based, read-only OS keychain command without retaining stderr. */
function executeKeychainCommand(command: KeychainCommand): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command.executable, command.args, {
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      reject(new KeychainCommandExecutionError());
      return;
    }

    let settled = false;
    let outputSize = 0;
    const chunks: Buffer[] = [];
    const timeout = setTimeout(() => {
      child.kill();
      finishWithError();
    }, COMMAND_TIMEOUT_MS);

    function finishWithError(): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      reject(new KeychainCommandExecutionError());
    }

    const stdout = child.stdout;
    if (!stdout) {
      child.kill();
      finishWithError();
      return;
    }

    stdout.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      outputSize += bytes.length;
      if (outputSize > MAX_SECRET_BYTES) {
        child.kill();
        finishWithError();
        return;
      }
      chunks.push(bytes);
    });

    stdout.once("error", () => {
      child.kill();
      finishWithError();
    });
    child.once("error", finishWithError);
    child.once("close", (code) => {
      if (settled) {
        return;
      }
      if (code !== 0) {
        finishWithError();
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(Buffer.concat(chunks, outputSize));
    });
  });
}

/**
 * Creates a read-only provider for OS keychain entries. Captured stdout is
 * decoded as UTF-8 verbatim; it is never trimmed or written to logs.
 */
export function createKeychainSecretStore(opts: KeychainSecretStoreOptions = {}): SecretStoreProvider {
  const service = opts.service ?? "taskwright";
  const platform = opts.platform ?? process.platform;
  const commandRunner = opts.commandRunner ?? executeKeychainCommand;
  const nativeEntryFactory = opts.nativeEntryFactory ?? createMacNativeEntry;

  return {
    async resolve(name: string): Promise<string> {
      if (!isValidIdentifier(service) || !isValidIdentifier(name)) {
        throw new InvalidSecretReferenceError();
      }

      if (platform === "darwin") {
        let entry: NativeKeychainEntry;
        try {
          entry = await nativeEntryFactory(service, name);
          const value = await entry.getPassword();
          if (value === null || value.length === 0) {
            throw new SecretNotFoundError();
          }
          return value;
        } catch (error) {
          if (error instanceof SecretNotFoundError) {
            throw error;
          }
          throw new KeychainUnavailableError();
        }
      }

      if (platform !== "linux") {
        throw new UnsupportedPlatformError();
      }
      const command = buildLinuxSecretToolCommand(service, name);
      let output: Uint8Array;
      try {
        output = await commandRunner(command);
      } catch {
        throw new KeychainUnavailableError();
      }

      try {
        const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output);
        if (value.length === 0) {
          throw new SecretNotFoundError();
        }
        return value;
      } catch (error) {
        if (error instanceof SecretNotFoundError) {
          throw error;
        }
        throw new KeychainUnavailableError();
      }
    },
  };
}

/** Provides ADR-003 `secrets` and ADR-006's versioned `secrets` service. */
export function createKeychainSecretsPlugin(opts: KeychainSecretStoreOptions = {}): DefinedPlugin {
  const store = createKeychainSecretStore(opts);
  return definePlugin({
    id: "secrets-keychain",
    version: "0.1.0",
    provides: {
      secrets: store,
      services: [
        defineService("secrets", "1.0.0", {
          resolve: (name: string) => store.resolve(name),
        }),
      ],
    },
  });
}

/** Standard factory for configured `@taskwright/secrets-keychain` loading (ADR-003). */
export function createPlugin(context?: PluginFactoryContext<KeychainSecretStoreOptions>): DefinedPlugin {
  return createKeychainSecretsPlugin(context?.options);
}

export default createPlugin();
