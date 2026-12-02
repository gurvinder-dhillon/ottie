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
import { verifyPluginChecksum } from "./checksum.js";
import { DisposalStack } from "./disposal.js";
import type { DeferrableResource } from "./disposal.js";
import { InProcessPluginHost } from "./in-process-host.js";
import { TargetRouter } from "./router.js";
import type { RouteMatch } from "./router.js";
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
 */
export class TaskwrightKernel implements AsyncDisposable {
  readonly router = new TargetRouter();

  private readonly kernelStack = new DisposalStack();
  private readonly loadedPlugins = new Map<string, LoadedPlugin>();
  private readonly hooksList: PluginHooks[] = [];
  private readonly secretStores = new Map<string, SecretStoreProvider>();

  get plugins(): ReadonlyMap<string, LoadedPlugin> {
    return this.loadedPlugins;
  }

  async loadPluginFromConfig(rawEntry: PluginConfigEntry, opts: LoadPluginOptions = {}): Promise<LoadedPlugin> {
    const entry = PluginConfigEntrySchema.parse(rawEntry);
    if (this.loadedPlugins.has(entry.id)) {
      throw new Error(`Plugin "${entry.id}" is already loaded`);
    }

    const baseDir = opts.baseDir ?? process.cwd();
    const verifiedPath = verifyPluginChecksum(entry, baseDir);

    const host =
      entry.host === "in-process"
        ? await InProcessPluginHost.loadModule(verifiedPath, entry)
        : await StdioPluginHost.spawn(entry, {
            ...opts,
            cwd: opts.cwd ?? baseDir,
          });

    return this.attachHost(host);
  }

  async registerPlugin(plugin: DefinedPlugin): Promise<LoadedPlugin> {
    if (this.loadedPlugins.has(plugin.manifest.id)) {
      throw new Error(`Plugin "${plugin.manifest.id}" is already loaded`);
    }
    const host = await InProcessPluginHost.create(plugin);
    return this.attachHost(host);
  }

  private attachHost(host: InProcessPluginHost | StdioPluginHost): LoadedPlugin {
    const loaded: LoadedPlugin = { manifest: host.manifest, host };
    this.loadedPlugins.set(host.manifest.id, loaded);

    if (host.driver) {
      this.router.register(host.driver);
    }
    if (host.hooks) {
      this.hooksList.push(host.hooks);
    }
    if (host.secrets) {
      this.secretStores.set(host.manifest.id, host.secrets);
    }

    this.kernelStack.defer(async () => {
      if (host.driver) {
        this.router.unregister(host.driver.id);
      }
      if (host.hooks) {
        const idx = this.hooksList.indexOf(host.hooks);
        if (idx !== -1) {
          this.hooksList.splice(idx, 1);
        }
      }
      this.secretStores.delete(host.manifest.id);
      this.loadedPlugins.delete(host.manifest.id);
      await host.dispose();
    });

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
    await this.kernelStack.dispose();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}
