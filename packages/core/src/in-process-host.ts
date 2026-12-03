import { pathToFileURL } from "node:url";
import { PluginManifestSchema } from "@taskwright/protocol";
import type {
  ActivityDefinition,
  DefinedPlugin,
  DriverProvider,
  PluginConfigEntry,
  PluginFactory,
  PluginHooks,
  PluginManifest,
  SecretStoreProvider,
  ServiceDefinition,
  ServiceLookup,
} from "@taskwright/protocol";
import { PluginVersionMismatchError } from "./checksum.js";
import { DisposalStack } from "./disposal.js";
import type { EventBus } from "./event-bus.js";

/** What the kernel gives a plugin's setup() and createPlugin() factory (ADR-003, ADR-006). */
export interface KernelBindings {
  readonly services: ServiceLookup;
  readonly events: EventBus;
  readonly secretResolver?: SecretStoreProvider;
}

/**
 * Hosts an in-process TypeScript/ESM plugin with its own LIFO DisposalStack
 * (ADR-003).
 */
export class InProcessPluginHost implements AsyncDisposable {
  readonly manifest: PluginManifest;
  readonly driver?: DriverProvider;
  readonly hooks?: PluginHooks;
  readonly secrets?: SecretStoreProvider;
  readonly services: readonly ServiceDefinition[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly activities: readonly ActivityDefinition<any, any>[];
  private readonly stack = new DisposalStack();

  private constructor(plugin: DefinedPlugin) {
    this.manifest = PluginManifestSchema.parse(plugin.manifest);
    if (plugin.provides.driver !== undefined) {
      this.driver = plugin.provides.driver;
    }
    if (plugin.provides.hooks !== undefined) {
      this.hooks = plugin.provides.hooks;
    }
    if (plugin.provides.secrets !== undefined) {
      this.secrets = plugin.provides.secrets;
    }
    this.services = plugin.provides.services ?? [];
    this.activities = plugin.provides.activities ?? [];
  }

  static async create(plugin: DefinedPlugin, bindings?: KernelBindings): Promise<InProcessPluginHost> {
    const host = new InProcessPluginHost(plugin);

    if (plugin.provides.driver?.dispose) {
      const driver = plugin.provides.driver;
      host.stack.defer(() => driver.dispose?.());
    }

    try {
      if (plugin.setup) {
        const unbound = (): never => {
          throw new Error(`Plugin "${plugin.manifest.id}" uses services or events outside a kernel`);
        };
        await plugin.setup({
          defer: (resource) => {
            host.stack.defer(resource);
          },
          services: bindings?.services ?? { get: unbound, has: () => false, list: () => [] },
          on: (event, handler) => {
            host.stack.defer(bindings ? bindings.events.observe(event, handler) : unbound());
          },
          wrap: (event, handler) => {
            host.stack.defer(bindings ? bindings.events.wrap(event, handler) : unbound());
          },
        });
      }
    } catch (err) {
      await host.stack.dispose();
      throw err;
    }

    return host;
  }

  static async loadModule(
    resolvedPath: string,
    entry: PluginConfigEntry,
    bindings?: KernelBindings,
  ): Promise<InProcessPluginHost> {
    const mod = (await import(pathToFileURL(resolvedPath).href)) as {
      createPlugin?: unknown;
      default?: unknown;
    };

    let exported: unknown = mod.default;
    if (typeof mod.createPlugin === "function") {
      const secretResolver: SecretStoreProvider = bindings?.secretResolver ?? {
        resolve: async () => {
          throw new Error(`Plugin "${entry.id}" requested a secret outside a kernel`);
        },
      };
      exported = await (mod.createPlugin as PluginFactory)({
        secretResolver,
        options: {},
      });
    }

    if (typeof exported !== "object" || exported === null || !("manifest" in exported) || !("provides" in exported)) {
      throw new Error(
        `In-process plugin "${entry.id}" (${resolvedPath}) must export createPlugin(context) or default-export a plugin created with definePlugin()`,
      );
    }

    const plugin = exported as DefinedPlugin;
    const manifest = PluginManifestSchema.parse(plugin.manifest);

    if (manifest.id !== entry.id) {
      throw new Error(`In-process plugin manifest id "${manifest.id}" does not match configured id "${entry.id}"`);
    }
    if (manifest.version !== entry.version) {
      throw new PluginVersionMismatchError(entry.id, entry.version, manifest.version);
    }

    return InProcessPluginHost.create(plugin, bindings);
  }

  async dispose(): Promise<void> {
    await this.stack.dispose();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}
