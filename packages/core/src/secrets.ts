import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SecretRefSchema } from "@taskwright/protocol";
import type { SecretRef, SecretStoreProvider } from "@taskwright/protocol";

export const REDACTED_MARKER = "[REDACTED]" as const;

export interface SecretsContext {
  /**
   * Creates an opaque reference to a named secret. Flows never receive raw
   * secret values; the driver resolves the reference at the moment of typing
   * (Threat Model T1).
   */
  ref(name: string): SecretRef;
}

export function createSecretsContext(): SecretsContext {
  return {
    ref(name: string): SecretRef {
      return SecretRefSchema.parse({ $secret: name });
    },
  };
}

export interface SecretLeak {
  readonly location: string;
  readonly secretIndex: number;
}

/**
 * Tracks resolved secret values in memory and masks them out of strings,
 * structured objects, snapshots, logs, events, and Error messages/stacks
 * (Threat Model T1).
 */
export class SecretMasker {
  private readonly values = new Set<string>();
  private sortedCache: string[] | undefined;

  register(secretValue: string): void {
    if (secretValue.length === 0) {
      return;
    }
    if (!this.values.has(secretValue)) {
      this.values.add(secretValue);
      this.sortedCache = undefined;
    }
  }

  get registeredCount(): number {
    return this.values.size;
  }

  private getSortedValues(): readonly string[] {
    if (!this.sortedCache) {
      // Mask longer values first to handle substring overlaps cleanly.
      this.sortedCache = [...this.values].sort((a, b) => b.length - a.length);
    }
    return this.sortedCache;
  }

  maskString(input: string): string {
    if (this.values.size === 0 || input.length === 0) {
      return input;
    }
    let out = input;
    for (const secret of this.getSortedValues()) {
      if (out.includes(secret)) {
        out = out.split(secret).join(REDACTED_MARKER);
      }
    }
    return out;
  }

  maskError(error: unknown): Error {
    if (error instanceof Error) {
      const masked = new Error(this.maskString(error.message));
      masked.name = error.name;
      if (error.stack !== undefined) {
        masked.stack = this.maskString(error.stack);
      }
      return masked;
    }
    return new Error(this.maskString(String(error)));
  }

  maskValue<T>(value: T): T {
    if (this.values.size === 0 || value === null || value === undefined) {
      return value;
    }
    if (typeof value === "string") {
      return this.maskString(value) as T;
    }
    if (value instanceof Error) {
      return this.maskError(value) as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.maskValue(item)) as T;
    }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      const masked: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(record)) {
        masked[k] = this.maskValue(v);
      }
      return masked as T;
    }
    return value;
  }

  /**
   * Scans an in-memory map of named artifacts (logs, events, snapshots,
   * lockfiles, buffers) for any registered or explicitly supplied secret values.
   */
  scanArtifacts(
    artifacts: Record<string, string | Uint8Array | unknown>,
    extraSecrets: readonly string[] = [],
  ): SecretLeak[] {
    const secrets = [...new Set([...this.values, ...extraSecrets])].filter((s) => s.length > 0);
    const leaks: SecretLeak[] = [];
    if (secrets.length === 0) {
      return leaks;
    }

    for (const [location, raw] of Object.entries(artifacts)) {
      const text =
        typeof raw === "string"
          ? raw
          : raw instanceof Uint8Array
            ? Buffer.from(raw).toString("utf8")
            : JSON.stringify(raw);
      if (!text) continue;

      for (let i = 0; i < secrets.length; i++) {
        const secret = secrets[i];
        if (secret && text.includes(secret)) {
          leaks.push({ location, secretIndex: i });
        }
      }
    }

    return leaks;
  }

  /**
   * Recursively scans all files in `dir` for any injected secret values.
   */
  scanDirectory(dir: string, extraSecrets: readonly string[] = []): SecretLeak[] {
    const artifacts: Record<string, Uint8Array> = {};

    const walk = (currentDir: string): void => {
      for (const entry of readdirSync(currentDir)) {
        const fullPath = join(currentDir, entry);
        const st = statSync(fullPath);
        if (st.isDirectory()) {
          walk(fullPath);
        } else if (st.isFile()) {
          artifacts[fullPath] = readFileSync(fullPath);
        }
      }
    };

    walk(dir);
    return this.scanArtifacts(artifacts, extraSecrets);
  }

  /**
   * Throws an Error listing every leaking artifact location if any secret value
   * is detected. Never prints the secret value itself.
   */
  assertNoLeaks(artifacts: Record<string, string | Uint8Array | unknown>, extraSecrets: readonly string[] = []): void {
    const leaks = this.scanArtifacts(artifacts, extraSecrets);
    if (leaks.length > 0) {
      const locations = [...new Set(leaks.map((l) => l.location))].join(", ");
      throw new Error(`Secret leak detected in ${leaks.length} artifact(s): ${locations}`);
    }
  }

  assertDirectoryClean(dir: string, extraSecrets: readonly string[] = []): void {
    const leaks = this.scanDirectory(dir, extraSecrets);
    if (leaks.length > 0) {
      const locations = [...new Set(leaks.map((l) => l.location))].join(", ");
      throw new Error(`Secret leak detected in ${leaks.length} file(s): ${locations}`);
    }
  }
}

/**
 * Wraps a `SecretStoreProvider` so every resolved secret value is immediately
 * registered with `masker` before being returned to the driver.
 */
export function createMaskingSecretResolver(store: SecretStoreProvider, masker: SecretMasker): SecretStoreProvider {
  return {
    async resolve(name: string): Promise<string> {
      const value = await store.resolve(name);
      masker.register(value);
      return value;
    },
  };
}
