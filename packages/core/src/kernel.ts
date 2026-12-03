import { PluginConfigEntrySchema } from "@taskwright/protocol";
import type {
  ActionResult,
  DefinedPlugin,
  DriverProvider,
  ParsedSelector,
  PluginActionEvent,
  PluginConfigEntry,
  PluginHookContext,
  PluginHooks,
  PluginManifest,
  SecretStoreProvider,
  TargetDescriptor,
} from "@taskwright/protocol";
import { ActivityRegistry } from "./activity-registry.js";
import { verifyPluginChecksum } from "./checksum.js";
import { DisposalStack } from "./disposal.js";
import type { DeferrableResource } from "./disposal.js";
import { EventBus } from "./event-bus.js";
import { InProcessPluginHost } from "./in-process-host.js";
import { terminateProcessTree } from "./process-tree.js";
import { TargetRouter } from "./router.js";
import type { RouteMatch } from "./router.js";
import { SecretMasker, createMaskingSecretResolver, createSecretsContext } from "./secrets.js";
import type { SecretsContext } from "./secrets.js";
import { ServiceRegistry } from "./service-registry.js";
import { StdioPluginHost } from "./stdio-host.js";
import type { StdioHostOptions } from "./stdio-host.js";

export interface LoadPluginOptions extends StdioHostOptions {
  baseDir?: string;
}

export interface LoadedPlugin {
  readonly manifest: PluginManifest;
  readonly host: InProcessPluginHost | StdioPluginHost;
}

export interface ScopedContext extends AsyncDisposable {
  readonly id: string;
  defer(resource: DeferrableResource): void;
  dispose(): Promise<void>;
}

export interface RunScope extends ScopedContext {
  readonly runId: string;
  withStep<T>(stepId: string, fn: (step: StepScope) => Promise<T> | T): Promise<T>;
}

export interface StepScope extends ScopedContext {
  readonly runId: string;
  readonly stepId: string;
}

/**
 * The Taskwright Automation Kernel (ADR-003):
 * - Loads in-process and stdio plugins pinned by version and checksum.
 * - Routes targets to the highest-scoring DriverProvider.
 * - Invokes plugin hooks in registration order.
 * - Manages LIFO disposal stacks per plugin, run, and step.
 * - Holds the open service registry, observe-or-wrap events and activities (ADR-006).
 */
export class TaskwrightKernel implements AsyncDisposable {
  readonly router = new TargetRouter();
  readonly events = new EventBus();
  readonly services = new ServiceRegistry(this.events);
  readonly activities = new ActivityRegistry(this.services);
  readonly masker = new SecretMasker();
  readonly secrets: SecretsContext = createSecretsContext();

  private readonly kernelStack = new DisposalStack();
  private readonly loadedPlugins = new Map<string, LoadedPlugin>();
  private readonly hooksList: PluginHooks[] = [];
  private readonly secretStores = new Map<string, SecretStoreProvider>();
  private readonly unloaders = new Map<string, () => Promise<void>>();
  private readonly inflightStdioPids = new Set<number>();
  private readonly disposeAbort = new AbortController();
  private disposed = false;
  private readonly bindings = {
    services: this.services,
    events: this.events,
    secretResolver: this.createDriverSecretResolver(),
  };

  get plugins(): ReadonlyMap<string, LoadedPlugin> {
    return this.loadedPlugins;
  }

  async loadPluginFromConfig(rawEntry: PluginConfigEntry, opts: LoadPluginOptions = {}): Promise<LoadedPlugin> {
    if (this.disposed) {
      throw new Error("Cannot load plugin into a disposed TaskwrightKernel");
    }
    const entry = PluginConfigEntrySchema.parse(rawEntry);
    if (this.loadedPlugins.has(entry.id)) {
      throw new Error(`Plugin "${entry.id}" is already loaded`);
    }

    const baseDir = opts.baseDir ?? process.cwd();
    const verifiedPath = verifyPluginChecksum(entry, baseDir);

    let spawnedPid: number | undefined;
    let host: InProcessPluginHost | StdioPluginHost;
    try {
      host =
        entry.host === "in-process"
          ? await InProcessPluginHost.loadModule(verifiedPath, entry, this.bindings)
          : await StdioPluginHost.spawn(entry, {
              ...opts,
              cwd: opts.cwd ?? baseDir,
              signal: opts.signal ? AbortSignal.any([opts.signal, this.disposeAbort.signal]) : this.disposeAbort.signal,
              onSpawn: (pid) => {
                spawnedPid = pid;
                this.inflightStdioPids.add(pid);
                opts.onSpawn?.(pid);
              },
            });
    } finally {
      if (spawnedPid !== undefined) {
        this.inflightStdioPids.delete(spawnedPid);
      }
    }

    if (this.disposed) {
      await host.dispose();
      throw new Error(`TaskwrightKernel was disposed while loading plugin "${entry.id}"`);
    }

    return this.attachHost(host);
  }

  async registerPlugin(plugin: DefinedPlugin): Promise<LoadedPlugin> {
    if (this.loadedPlugins.has(plugin.manifest.id)) {
      throw new Error(`Plugin "${plugin.manifest.id}" is already loaded`);
    }
    const host = await InProcessPluginHost.create(plugin, this.bindings);
    return this.attachHost(host);
  }

  /** Unloads one plugin: its services, activities, events and resources go, last in first out. */
  async unloadPlugin(pluginId: string): Promise<void> {
    const unload = this.unloaders.get(pluginId);
    if (!unload) throw new Error(`Plugin "${pluginId}" is not loaded`);
    await unload();
  }

  private async attachHost(host: InProcessPluginHost | StdioPluginHost): Promise<LoadedPlugin> {
    const pluginId = host.manifest.id;
    const registrations: Array<() => void> = [];
    try {
      if (host instanceof StdioPluginHost && (host.manifest.provides.activities?.length ?? 0) > 0) {
        throw new Error(`Plugin "${pluginId}": activities from stdio plugins are not supported yet; provide a service`);
      }
      for (const service of host.services) {
        registrations.push(
          this.services.provide(pluginId, service.descriptor, service.implementation, {
            replaces: host.manifest.replaces ?? [],
          }),
        );
      }
      for (const activity of host.activities) {
        registrations.push(this.activities.register(pluginId, activity));
      }
    } catch (error) {
      for (const unregister of registrations.reverse()) unregister();
      await host.dispose();
      throw error;
    }

    const loaded: LoadedPlugin = { manifest: host.manifest, host };
    this.loadedPlugins.set(pluginId, loaded);

    if (host.driver) {
      this.router.register(host.driver);
    }
    if (host.hooks) {
      this.hooksList.push(host.hooks);
    }
    if (host.secrets) {
      this.secretStores.set(host.manifest.id, host.secrets);
    }

    let unloaded = false;
    const unload = async (): Promise<void> => {
      if (unloaded) return;
      unloaded = true;
      this.unloaders.delete(pluginId);
      for (const unregister of registrations.reverse()) unregister();
      if (host.driver) {
        this.router.unregister(host.driver.id);
      }
      if (host.hooks) {
        const idx = this.hooksList.indexOf(host.hooks);
        if (idx !== -1) {
          this.hooksList.splice(idx, 1);
        }
      }
      this.secretStores.delete(pluginId);
      this.loadedPlugins.delete(pluginId);
      await host.dispose();
    };
    this.unloaders.set(pluginId, unload);
    this.kernelStack.defer(unload);

    return loaded;
  }

  routeTarget(target: TargetDescriptor): Promise<RouteMatch> {
    return this.router.route(target);
  }

  getDriver(driverId: string): DriverProvider | undefined {
    return this.router.list().find((provider) => provider.id === driverId);
  }

  getSecretStore(pluginId: string): SecretStoreProvider | undefined {
    return this.secretStores.get(pluginId);
  }

  /**
   * Returns a driver-facing `SecretStoreProvider` that resolves secrets from
   * the active secrets service (ADR-006) or registered secret store (ADR-003)
   * and automatically registers every resolved value with `kernel.masker`.
   */
  createDriverSecretResolver(pluginId?: string): SecretStoreProvider {
    const store: SecretStoreProvider = {
      resolve: async (name: string): Promise<string> => {
        if (pluginId !== undefined) {
          const explicit = this.secretStores.get(pluginId);
          if (!explicit) {
            throw new Error(`Secret store plugin "${pluginId}" is not loaded`);
          }
          return explicit.resolve(name);
        }
        if (this.services.has("secrets")) {
          const svc = this.services.get<{
            resolve(secretName: string): Promise<string>;
          }>("secrets");
          return svc.resolve(name);
        }
        const firstStore = this.secretStores.values().next().value;
        if (firstStore) {
          return firstStore.resolve(name);
        }
        throw new Error("No secret store plugin is loaded");
      },
    };
    return createMaskingSecretResolver(store, this.masker);
  }

  async runBeforeActionHooks(ctx: PluginHookContext, event: PluginActionEvent): Promise<void> {
    for (const hooks of this.hooksList) {
      if (hooks.beforeAction) {
        await hooks.beforeAction(ctx, event);
      }
    }
  }

  async runAfterActionHooks(ctx: PluginHookContext, event: PluginActionEvent, result: ActionResult): Promise<void> {
    for (const hooks of this.hooksList) {
      if (hooks.afterAction) {
        await hooks.afterAction(ctx, event, result);
      }
    }
  }

  async runOnTargetNotFoundHooks(ctx: PluginHookContext, selector: ParsedSelector): Promise<void> {
    for (const hooks of this.hooksList) {
      if (hooks.onTargetNotFound) {
        await hooks.onTargetNotFound(ctx, selector);
      }
    }
  }

  /**
   * Executes `fn` inside a run-scoped LIFO disposal stack. Step scopes created
   * via `run.withStep()` dispose before the run scope; the run scope disposes
   * before kernel plugins.
   */
  async withRun<T>(runId: string, fn: (run: RunScope) => Promise<T> | T): Promise<T> {
    const runStack = new DisposalStack();

    const runScope: RunScope = {
      id: runId,
      runId,
      defer: (resource) => {
        runStack.defer(resource);
      },
      dispose: () => runStack.dispose(),
      [Symbol.asyncDispose]: () => runStack.dispose(),
      withStep: async <S>(stepId: string, stepFn: (step: StepScope) => Promise<S> | S): Promise<S> => {
        const stepStack = new DisposalStack();
        const stepScope: StepScope = {
          id: `${runId}:${stepId}`,
          runId,
          stepId,
          defer: (resource) => {
            stepStack.defer(resource);
          },
          dispose: () => stepStack.dispose(),
          [Symbol.asyncDispose]: () => stepStack.dispose(),
        };
        try {
          return await stepFn(stepScope);
        } finally {
          await stepStack.dispose();
        }
      },
    };

    try {
      return await fn(runScope);
    } finally {
      await runStack.dispose();
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.disposeAbort.abort();
    const inflight = [...this.inflightStdioPids];
    await Promise.all([this.kernelStack.dispose(), ...inflight.map((pid) => terminateProcessTree(pid))]);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}
