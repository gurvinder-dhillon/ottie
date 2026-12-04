// SPDX-License-Identifier: Apache-2.0
// Web pages and desktop apps on a driver, shared by flows (`ctx.web`, `ctx.desktop`) and library mode (`web`,
// `desktop`). Each handle closes its target at most once.

import type { DriverProvider, TargetDescriptor } from "@taskwright/protocol";
import type { LocatorHooks } from "@taskwright/locators";
import { locatorOn } from "./locator.js";
import type { LocatorActionObserver } from "./locator.js";
import type { LocatorOptions as EngineLocatorOptions } from "@taskwright/locators";
import type { DesktopApp, LaunchOptions, WebPage } from "./workflow.js";

/** The flow needs a driver that is not loaded, or a loaded driver cannot open targets. */
export class DriverUnavailableError extends Error {
  constructor(kind: "web" | "desktop", driverId: string, need: string) {
    super(
      `ctx.${kind} needs the "${driverId}" driver with ${need}(). Load it into the kernel first, ` +
        `for example ${kind === "web" ? "@taskwright/provider-playwright" : "@taskwright/provider-agent-desktop"}.`,
    );
    this.name = "DriverUnavailableError";
  }
}

interface WebDriver extends DriverProvider {
  getPage?(targetId: string): unknown;
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate(targetId: string, url: string): Promise<void>;
}

interface DesktopDriver extends DriverProvider {
  launchApp(app: string, options?: Record<string, unknown>): Promise<TargetDescriptor>;
  closeApp(targetId: string, options?: { force?: boolean }): Promise<void>;
}

function has<K extends string>(
  driver: DriverProvider | undefined,
  ...methods: K[]
): driver is DriverProvider & Record<K, unknown> {
  return (
    driver !== undefined &&
    methods.every((m) => typeof (driver as unknown as Record<string, unknown>)[m] === "function")
  );
}

function once(fn: () => Promise<void>): () => Promise<void> {
  let done = false;
  return async () => {
    if (done) return;
    done = true;
    await fn();
  };
}

/** @internal */
export interface TargetHooks {
  readonly mask: (text: string) => string;
  readonly observe?: (targetId: string) => LocatorActionObserver;
  /** Extra engine options per selector, e.g. healing from the lockfile (PH1-T03). */
  readonly locatorOptions?: (selector: string, driverId: string) => EngineLocatorOptions;
  readonly locatorHooks?: LocatorHooks;
}

/** @internal Opens `url` on a web driver (Playwright by default). */
export async function openWebPage(
  driver: DriverProvider | undefined,
  driverId: string,
  url: string,
  { mask, observe, locatorOptions, locatorHooks }: TargetHooks,
): Promise<WebPage> {
  if (!has(driver, "openPage", "closePage", "navigate")) throw new DriverUnavailableError("web", driverId, "openPage");
  const web = driver as unknown as WebDriver;
  const target = await web.openPage(url);
  const onAction = observe?.(target.id);
  return {
    target,
    locator: (selector, options) =>
      locatorOn(
        web,
        target.id,
        selector,
        mask,
        { ...locatorOptions?.(selector, driverId), ...options },
        onAction,
        locatorHooks,
      ),
    goto: (to) => web.navigate(target.id, to),
    close: once(() => web.closePage(target.id)),
    playwright: <P>() => {
      const raw = web.getPage?.(target.id);
      if (!raw) throw new Error(`the "${driverId}" driver does not expose a Playwright page`);
      return raw as P;
    },
  };
}

/** @internal Launches `app` on a desktop driver (agent-desktop by default), never attaching to one already open. */
export async function launchDesktopApp(
  driver: DriverProvider | undefined,
  driverId: string,
  app: string,
  options: LaunchOptions,
  { mask, observe, locatorOptions, locatorHooks }: TargetHooks,
): Promise<DesktopApp> {
  if (!has(driver, "launchApp", "closeApp")) throw new DriverUnavailableError("desktop", driverId, "launchApp");
  const desktop = driver as unknown as DesktopDriver;
  const target = await desktop.launchApp(app, { ...options });
  const onAction = observe?.(target.id);
  return {
    target,
    locator: (selector, options) =>
      locatorOn(
        desktop,
        target.id,
        selector,
        mask,
        { ...locatorOptions?.(selector, driverId), ...options },
        onAction,
        locatorHooks,
      ),
    close: once(() => desktop.closeApp(target.id)),
  };
}
