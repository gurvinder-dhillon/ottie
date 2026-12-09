// SPDX-License-Identifier: Apache-2.0
// Library mode (PH1-T35): drive one web page or desktop app from any code (a script, a UiPath "Invoke Process", a
// LangGraph node) with no kernel, journal or config to set up. Same locators and secret references as a flow, but
// nothing is journaled: a call that is interrupted is not resumed. Use `workflow()` when you need that.

import { OttieKernel } from "@ottie-ai/core";
import { definePlugin } from "@ottie-ai/protocol";
import type { DriverProvider, SecretRef, SecretStoreProvider } from "@ottie-ai/protocol";
import { createEnvSecretStore } from "@ottie-ai/secrets-env";
import { maskError } from "./locator.js";
import { launchDesktopApp, openWebPage } from "./targets.js";
import { activeFlowContext } from "./steps.js";
import type { DesktopApp, LaunchOptions, WebPage } from "./workflow.js";

export interface LibraryOptions {
  /** Where `secrets.ref(name)` values come from (default: environment variables). Resolved values are masked. */
  readonly secrets?: SecretStoreProvider;
  /**
   * Creates the driver to use instead of the default one: a `DriverProvider` with `openPage` for web, `launchApp`
   * for desktop. Pass it the given `secretResolver`, which resolves `secrets.ref()` and masks the values. The driver
   * is disposed when the page or app closes.
   */
  readonly driver?: (context: { readonly secretResolver: SecretStoreProvider }) => DriverProvider;
}

export interface WebOpenOptions extends LibraryOptions {
  /** Launch Chromium headless (default true). Ignored when `browser` or `driver` is given. */
  readonly headless?: boolean;
  /** An existing Playwright `Browser` to open the page in; it stays open when the page closes. */
  readonly browser?: unknown;
}

export interface DesktopLaunchOptions extends LibraryOptions, LaunchOptions {}

/** A web page opened in library mode. Close it, or declare it with `await using`, to close the browser too. */
export interface LibraryPage extends WebPage, AsyncDisposable {}

/** A desktop app launched in library mode. Close it, or declare it with `await using`, to quit the app. */
export interface LibraryApp extends DesktopApp, AsyncDisposable {}

/** First-party driver packages, by driver id, loaded on first use (they are optional peer dependencies). */
export const DRIVER_PACKAGES: Readonly<
  Record<string, { readonly module: string; readonly factory: string; readonly peer: string }>
> = {
  playwright: { module: "@ottie-ai/provider-playwright", factory: "createPlaywrightProvider", peer: "playwright" },
  "provider-agent-desktop": {
    module: "@ottie-ai/provider-agent-desktop",
    factory: "createAgentDesktopProvider",
    peer: "",
  },
  "provider-java": { module: "@ottie-ai/provider-java", factory: "createJavaProvider", peer: "" },
};

const DEFAULT_IDS = { web: "playwright", desktop: "provider-agent-desktop" } as const;

/** A driver package library mode needs is not installed. */
export class DriverNotInstalledError extends Error {
  constructor(kind: "web" | "desktop", driverId: string = DEFAULT_IDS[kind]) {
    const pkg = DRIVER_PACKAGES[driverId];
    super(
      pkg
        ? `${kind}.${kind === "web" ? "open" : "launch"}() needs ${pkg.module}: npm install ${pkg.module} ${pkg.peer}`.trim()
        : `No driver "${driverId}" is registered: add its plugin to ottie.config.json, or pass it in the runtime's plugins.`,
    );
    this.name = "DriverNotInstalledError";
  }
}

/** @internal Imports a first-party driver package, or explains how to install it. */
export async function importDriverPackage(kind: "web" | "desktop", driverId: string): Promise<Record<string, unknown>> {
  const pkg = DRIVER_PACKAGES[driverId];
  if (!pkg) throw new DriverNotInstalledError(kind, driverId);
  try {
    // A variable specifier: the driver packages are optional peer dependencies, loaded only when used.
    const specifier: string = pkg.module;
    return (await import(specifier)) as Record<string, unknown>;
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_MODULE_NOT_FOUND") throw new DriverNotInstalledError(kind, driverId);
    throw error;
  }
}

async function defaultDriver(
  kind: "web" | "desktop",
  driverId: string,
  options: Record<string, unknown>,
  secretResolver: SecretStoreProvider,
): Promise<DriverProvider> {
  const mod = await importDriverPackage(kind, driverId);
  const create = mod[(DRIVER_PACKAGES[driverId] as { factory: string }).factory] as (
    opts: Record<string, unknown>,
  ) => DriverProvider;
  return create({ ...options, secretResolver });
}

/**
 * A kernel private to one page or app: a secret store, one driver, and masking. Disposing it disposes the driver
 * (closing the browser or the agent-desktop session).
 */
async function privateKernel(
  kind: "web" | "desktop",
  options: LibraryOptions,
  driverOptions: Record<string, unknown>,
  driverId: string = DEFAULT_IDS[kind],
): Promise<{ kernel: OttieKernel; driver: DriverProvider }> {
  const kernel = new OttieKernel();
  try {
    await kernel.registerPlugin(
      definePlugin({ id: "library-secrets", provides: { secrets: options.secrets ?? createEnvSecretStore() } }),
    );
    const secretResolver = kernel.createDriverSecretResolver();
    const driver = options.driver
      ? options.driver({ secretResolver })
      : await defaultDriver(kind, driverId, driverOptions, secretResolver);
    await kernel.registerPlugin(definePlugin({ id: `library-${kind}`, provides: { driver } }));
    return { kernel, driver };
  } catch (error) {
    await kernel.dispose();
    throw error;
  }
}

function disposable<T extends { close(): Promise<void> }>(handle: T, kernel: OttieKernel): T & AsyncDisposable {
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await handle.close();
      } finally {
        await kernel.dispose();
      }
    })());
  return Object.assign(Object.create(null) as object, handle, { close, [Symbol.asyncDispose]: close }) as T &
    AsyncDisposable;
}

export const web = {
  /**
   * Opens `url` in a new browser page, with no kernel, journal or config to set up. Close the page (or use
   * `await using`) to close the browser.
   *
   * @example
   * await using page = await web.open("https://example.com/login");
   * await page.locator("role=textbox[name='Password']").fill(secrets.ref("PORTAL_PASSWORD"));
   */
  async open(url: string, options: WebOpenOptions = {}): Promise<LibraryPage> {
    const run = activeFlowContext();
    if (run) {
      // Inside a workflow (#228): the run's page, journaled and traced, closed when the run ends.
      refuseLibraryOptions("web.open", options, ["headless", "browser", "driver", "secrets"]);
      return inRun(await run.web.open(url));
    }
    const driverOptions = {
      ...(options.headless !== undefined ? { headless: options.headless } : {}),
      ...(options.browser !== undefined ? { browser: options.browser } : {}),
    };
    const { kernel, driver } = await privateKernel("web", options, driverOptions);
    const mask = (text: string) => kernel.masker.maskString(text);
    try {
      return disposable(await openWebPage(driver, driver.id, url, { mask }), kernel);
    } catch (error) {
      await kernel.dispose();
      throw maskError(error, mask);
    }
  },
};

export const desktop = {
  /**
   * Launches `app` (a bundle id, name or path), never attaching to an instance that is already open (AGENTS.md
   * §7). Close the app (or use `await using`) to quit it.
   *
   * @example
   * await using app = await desktop.launch("com.example.Invoices");
   * await app.locator("id=invoice-number").fill("INV-1");
   */
  async launch(app: string, options: DesktopLaunchOptions = {}): Promise<LibraryApp> {
    const { args, env, cwd, timeoutMs, driverId, driverOptions } = options;
    const launchOptions: LaunchOptions = {
      ...(args !== undefined ? { args } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(driverOptions !== undefined ? { driverOptions } : {}),
    };
    const run = activeFlowContext();
    if (run) {
      // Inside a workflow (#228): launched by the run's driver, closed when the run ends (AGENTS.md §7).
      refuseLibraryOptions("desktop.launch", options, ["driver", "secrets"]);
      return inRun(await run.desktop.launch(app, { ...launchOptions, ...(driverId ? { driverId } : {}) }));
    }
    const { kernel, driver } = await privateKernel("desktop", options, {}, driverId);
    const mask = (text: string) => kernel.masker.maskString(text);
    try {
      return disposable(await launchDesktopApp(driver, driver.id, app, launchOptions, { mask }), kernel);
    } catch (error) {
      await kernel.dispose();
      throw maskError(error, mask);
    }
  },
};

export const secrets = {
  /** A reference to the secret `name`. The driver resolves it as it types; your code never sees the value. */
  ref(name: string): SecretRef {
    if (name.length === 0) throw new Error("a secret name must not be empty");
    return activeFlowContext()?.secrets.ref(name) ?? { $secret: name };
  },
};

/**
 * A reference to the secret `name`, inside a workflow or in library mode: `secrets.ref(name)`, shorter (#228). The
 * driver resolves it as it types; your code never sees the value.
 */
export function secret(name: string): SecretRef {
  return secrets.ref(name);
}

/** Library-only options make no sense inside a run, whose runtime already chose the driver and secrets. */
function refuseLibraryOptions(call: string, options: object, libraryOnly: readonly string[]): void {
  const given = libraryOnly.filter((name) => (options as Record<string, unknown>)[name] !== undefined);
  if (given.length > 0) {
    throw new Error(
      `${call} inside a workflow uses the runtime's driver and secrets; ${given.join(", ")} only apply in library mode`,
    );
  }
}

/** A run's page or app, also disposable; the run closes it when it ends either way. */
function inRun<T extends { close(): Promise<void> }>(handle: T): T & AsyncDisposable {
  return Object.assign(Object.create(null) as object, handle, { [Symbol.asyncDispose]: () => handle.close() }) as T &
    AsyncDisposable;
}
