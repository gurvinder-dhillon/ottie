import { definePlugin, defineService } from "@taskwright/protocol";
import type { DefinedPlugin, PluginFactoryContext, SecretStoreProvider } from "@taskwright/protocol";

export interface EnvSecretStoreOptions {
  /** Environment map to read from (defaults to `process.env`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional prefix prepended to secret names (e.g. `"TW_SECRET_"`). */
  prefix?: string;
}

export class SecretNotFoundError extends Error {
  constructor(public readonly secretName: string) {
    super(`Secret "${secretName}" is not set in environment`);
    this.name = "SecretNotFoundError";
  }
}

/**
 * Creates an environment-backed `SecretStoreProvider`. Throws
 * `SecretNotFoundError` when a requested secret is missing or empty, without
 * leaking any environment values.
 */
export function createEnvSecretStore(opts: EnvSecretStoreOptions = {}): SecretStoreProvider {
  const env = opts.env ?? process.env;
  const prefix = opts.prefix ?? "";

  return {
    async resolve(name: string): Promise<string> {
      const key = `${prefix}${name}`;
      const value = env[key];
      if (value === undefined || value.length === 0) {
        throw new SecretNotFoundError(name);
      }
      return value;
    },
  };
}

/**
 * Creates a `@taskwright/secrets-env` plugin providing both the ADR-003
 * `secrets` capability and the ADR-006 `"secrets"` service.
 */
export function createEnvSecretsPlugin(opts: EnvSecretStoreOptions = {}): DefinedPlugin {
  const store = createEnvSecretStore(opts);
  return definePlugin({
    id: "secrets-env",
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

/** Standard plugin factory for configured `@taskwright/secrets-env` loading (ADR-003). */
export function createPlugin(context?: PluginFactoryContext<EnvSecretStoreOptions>): DefinedPlugin {
  return createEnvSecretsPlugin(context?.options);
}

export default createPlugin();
