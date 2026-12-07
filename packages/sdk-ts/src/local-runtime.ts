// SPDX-License-Identifier: Apache-2.0
// One-call local runtime for `@ottie-ai/sdk` (PH1-T42): sets up a kernel with the SQLite journal,
// `ottie.config.json` profiles/plugins, environment secrets, and lazy web/desktop drivers on first use.

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { OttieKernel } from "@ottie-ai/core";
import { EXECUTOR_SERVICE, journalExecutorPlugin } from "@ottie-ai/journal";
import { definePlugin } from "@ottie-ai/protocol";
import type { DefinedPlugin, DriverProvider, PluginFactory, SecretStoreProvider } from "@ottie-ai/protocol";
import { createEnvSecretsPlugin } from "@ottie-ai/secrets-env";
import { DEFAULT_JOURNAL_PATH, modelCallBudgetSetting, resolveEnvironmentProfile } from "./config.js";
import { importDriverPackage } from "./library.js";
import { loadConfiguredPlugins } from "./plugin-loader.js";
import { createRuntime } from "./runtime.js";
import type { Runtime } from "./runtime.js";
import type { TraceOptions } from "./tracing.js";

export type LocalDriverFactory = (context: {
  readonly secretResolver: SecretStoreProvider;
}) => DriverProvider | Promise<DriverProvider>;

/**
 * Configures an optional driver for `createLocalRuntime`:
 * - `true` (default): load the standard optional peer dependency on first use (`@ottie-ai/provider-playwright` or `@ottie-ai/provider-agent-desktop`).
 * - `false`: do not auto-load this driver.
 * - a `DriverProvider` instance or factory function receiving `{ secretResolver }`.
 */
export type LocalDriverOption = boolean | DriverProvider | LocalDriverFactory;

export interface LocalRuntimeOptions {
  /** Working directory for `ottie.config.json` and relative journal paths (default `process.cwd()`). */
  readonly cwd?: string;
  /** SQLite journal file path (default: active environment profile's `journal`, or `.ottie/journal.db`). */
  readonly journal?: string;
  /** Custom secret store (overrides default environment secrets). */
  readonly secrets?: SecretStoreProvider;
  /** Optional web and desktop drivers, loaded on first use by default. */
  readonly drivers?: {
    readonly web?: LocalDriverOption;
    readonly desktop?: LocalDriverOption;
  };
  /** Project name recorded on every run (default: `ottie.config.json` `name` or folder name). */
  readonly project?: string;
  /** Environment profile selected from `ottie.config.json` (default: config `environment` or `dev`). */
  readonly environment?: string;
  /** Write a trace bundle for every run, under `trace.dir`. */
  readonly trace?: TraceOptions;
  /** At most this many model calls per run (AI steps); default: `settings.modelCallBudget` in config, else 50. */
  readonly modelCallBudget?: number;
  /** Additional plugins to register on top of any plugins declared in `ottie.config.json`. */
  readonly plugins?: readonly DefinedPlugin[];
  /** Driver id for `ctx.web` (default `playwright`). */
  readonly webDriver?: string;
  /** Driver id for `ctx.desktop` (default `provider-agent-desktop`). */
  readonly desktopDriver?: string;
  /** Read `ottie.config.json` from `cwd` when present (default `true`). */
  readonly config?: boolean;
}

/**
 * A self-contained local runtime created by `createLocalRuntime()`.
 * Call `dispose()` or declare with `await using` to close the journal and any loaded drivers.
 */
export interface LocalRuntime extends Runtime, AsyncDisposable {
  /** The underlying kernel, for inspecting loaded services/plugins or invoking activities. */
  readonly kernel: OttieKernel;
  /** Disposes the kernel, closing the SQLite journal and any loaded drivers. */
  dispose(): Promise<void>;
}

const DEFAULT_DRIVER_OPTIONS: Readonly<Record<string, Record<string, unknown>>> = { playwright: { headless: true } };

async function loadOptionalDriverPlugin(kind: "web" | "desktop", driverId: string, kernel: OttieKernel): Promise<void> {
  const mod = await importDriverPackage(kind, driverId);
  const createPlugin = mod["createPlugin"] as PluginFactory | undefined;
  if (typeof createPlugin !== "function") {
    throw new Error(`Driver package for "${driverId}" does not export createPlugin(context)`);
  }
  const plugin = await createPlugin({
    secretResolver: kernel.createDriverSecretResolver(),
    options: DEFAULT_DRIVER_OPTIONS[driverId] ?? {},
  });
  await kernel.registerPlugin(plugin);
}

/**
 * Creates a ready-to-run local Ottie runtime in one call (PH1-T42):
 * loads `ottie.config.json` plugins/profiles (when present), registers the SQLite journal
 * and environment secrets, and loads web/desktop drivers lazily on first use.
 *
 * @example
 * await using runtime = await createLocalRuntime();
 * const outcome = await runtime.run(myFlow, input, { runId: newRunId() });
 */
export async function createLocalRuntime(options: LocalRuntimeOptions = {}): Promise<LocalRuntime> {
  const cwd = options.cwd ?? process.cwd();
  const useConfig = options.config ?? true;
  const resolved = useConfig
    ? resolveEnvironmentProfile(cwd, options.environment)
    : {
        project: options.project ?? "default",
        environment: options.environment ?? "dev",
        journal: DEFAULT_JOURNAL_PATH,
        plugins: [],
        settings: {},
      };

  const project = options.project ?? resolved.project;
  const environment = options.environment ?? resolved.environment;
  const journalPath = resolve(cwd, options.journal ?? resolved.journal);
  mkdirSync(dirname(journalPath), { recursive: true });

  const kernel = new OttieKernel();
  try {
    if (options.secrets) {
      await kernel.registerPlugin(definePlugin({ id: "local-secrets", provides: { secrets: options.secrets } }));
    }

    if (useConfig) {
      await loadConfiguredPlugins(kernel, cwd, resolved.plugins);
    }

    for (const plugin of options.plugins ?? []) {
      await kernel.registerPlugin(plugin);
    }

    if (!kernel.services.has("secrets")) {
      await kernel.registerPlugin(createEnvSecretsPlugin());
    }

    if (!kernel.services.has(EXECUTOR_SERVICE)) {
      await kernel.registerPlugin(journalExecutorPlugin({ path: journalPath }));
    }

    const defaults = {
      web: options.webDriver ?? "playwright",
      desktop: options.desktopDriver ?? "provider-agent-desktop",
    };
    const loading = new Map<string, Promise<void>>();
    const ensureDriver = (kind: "web" | "desktop", driverId: string): Promise<void> => {
      if (kernel.getDriver(driverId)) return Promise.resolve();
      const existing = loading.get(driverId);
      if (existing) return existing;

      const task = (async () => {
        if (kernel.getDriver(driverId)) return;
        // `drivers.web` / `drivers.desktop` configure the kind's default driver; another id (a launch's
        // `driverId`) loads its first-party package.
        const spec = driverId === defaults[kind] ? options.drivers?.[kind] : undefined;
        if (spec === false) return;
        if (typeof spec === "function") {
          const driver = await spec({ secretResolver: kernel.createDriverSecretResolver() });
          await kernel.registerPlugin(definePlugin({ id: `local-${kind}`, provides: { driver } }));
          return;
        }
        if (typeof spec === "object" && spec !== null) {
          await kernel.registerPlugin(definePlugin({ id: `local-${kind}`, provides: { driver: spec } }));
          return;
        }
        await loadOptionalDriverPlugin(kind, driverId, kernel);
      })();

      loading.set(driverId, task);
      return task.finally(() => {
        if (!kernel.getDriver(driverId)) loading.delete(driverId);
      });
    };

    const budget = options.modelCallBudget ?? modelCallBudgetSetting(resolved.settings);
    const inner = createRuntime({
      kernel,
      project,
      environment,
      ...(options.webDriver !== undefined ? { webDriver: options.webDriver } : {}),
      ...(options.desktopDriver !== undefined ? { desktopDriver: options.desktopDriver } : {}),
      ...(options.trace !== undefined ? { trace: options.trace } : {}),
      ...(budget !== undefined ? { modelCallBudget: budget } : {}),
      ensureDriver,
    });

    let disposing: Promise<void> | undefined;
    const dispose = (): Promise<void> => (disposing ??= kernel.dispose());

    return {
      kernel,
      run: inner.run,
      resolvePause: inner.resolvePause,
      children: inner.children,
      events: inner.events,
      eventSummary: inner.eventSummary,
      dispose,
      [Symbol.asyncDispose]: dispose,
    };
  } catch (error) {
    await kernel.dispose();
    throw error;
  }
}
