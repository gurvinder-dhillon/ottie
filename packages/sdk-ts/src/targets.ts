// SPDX-License-Identifier: Apache-2.0
// Web pages and desktop apps on a driver, shared by flows (`ctx.web`, `ctx.desktop`) and library mode (`web`,
// `desktop`). Each handle closes its target at most once.

import { performance } from "node:perf_hooks";
import type {
  ActionResult,
  CoordinateAction,
  DriverProvider,
  Rect,
  TargetDescriptor,
  TextOrSecret,
} from "@ottie-ai/protocol";
import type { LocatorHooks } from "@ottie-ai/locators";
import { ActionFailedError, Locator, locatorOn } from "./locator.js";
import type { LocatorActionObserver, LocatorActionRecord } from "./locator.js";
import { callerLocation, markInternal } from "./location.js";
import type { LocatorOptions as EngineLocatorOptions } from "@ottie-ai/locators";
import type {
  ClickAtOptions,
  CoordinateApi,
  DesktopApp,
  LaunchOptions,
  TargetScreenshotOptions,
  WebPage,
} from "./workflow.js";

markInternal(import.meta.url); // so a coordinate action's location is the flow's line, not this file

/** The flow needs a driver that is not loaded, or a loaded driver cannot open targets. */
export class DriverUnavailableError extends Error {
  constructor(kind: "web" | "desktop", driverId: string, need: string) {
    super(
      `ctx.${kind} needs the "${driverId}" driver with ${need}(). Load it into the kernel first, ` +
        `for example ${kind === "web" ? "@ottie-ai/provider-playwright" : "@ottie-ai/provider-agent-desktop"}.`,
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

/** Tracks whether a secret was typed into the target, so a screenshot the driver cannot redact is refused. */
function secretTracker(onAction?: LocatorActionObserver) {
  const state = { secretTyped: false };
  const observe: LocatorActionObserver = (record: LocatorActionRecord) => {
    if (record.secret) state.secretTyped = true; // even a failed attempt may have typed part of it
    return onAction?.(record);
  };
  return { state, observe };
}

function isSecret(value: TextOrSecret): boolean {
  return typeof value === "object" && value !== null && "$secret" in value;
}

/** @internal Screenshots and actions at a point on one target (PH1-T07). */
function coordinateApi(
  driver: DriverProvider,
  driverId: string,
  targetId: string,
  mask: (text: string) => string,
  tracker: ReturnType<typeof secretTracker>,
): CoordinateApi {
  const at = async (action: CoordinateAction, secret: boolean): Promise<void> => {
    const location = callerLocation(); // before any await: the flow's line is on the stack
    const selector = `@(${action.x},${action.y})`;
    const started = performance.now();
    let result: ActionResult;
    if (!driver.performAt || !driver.capabilities.coordinateActions) {
      result = {
        ok: false,
        error: {
          code: "UNSUPPORTED_ACTION",
          message: `the "${driverId}" driver does not support coordinate actions`,
          retryable: false,
        },
      };
    } else {
      result = await driver.performAt(targetId, action);
    }
    const durationMs = result.durationMs ?? Number((performance.now() - started).toFixed(2));
    await tracker.observe({
      action: action.kind,
      selector,
      ok: result.ok,
      durationMs,
      ...(location ? { location } : {}),
      ...(secret ? { secret } : {}),
      ...(result.ok ? {} : { error: mask(result.error.message), errorCode: result.error.code }),
    });
    if (!result.ok) throw new ActionFailedError(selector, action.kind, result.error, mask);
  };
  return {
    async screenshot(options: TargetScreenshotOptions = {}) {
      if (!driver.captureScreenshot || !driver.capabilities.screenshots) {
        throw new Error(`the "${driverId}" driver does not take screenshots`);
      }
      const redact = driver.capabilities.redactedScreenshots === true;
      if (tracker.state.secretTyped && !redact) {
        throw new Error(
          `a secret was typed into this target, and the "${driverId}" driver cannot hide it in a screenshot (Threat Model T1)`,
        );
      }
      const rects: Rect[] = [];
      for (const m of options.mask ?? []) {
        if (m instanceof Locator) {
          const box = await m.boundingBox();
          if (!box) throw new Error(`cannot mask "${mask(m.selector)}": the driver reports no bounds for it`);
          rects.push(box);
        } else {
          rects.push(m);
        }
      }
      return driver.captureScreenshot(targetId, options.region, {
        ...(redact ? { redactSensitive: true } : {}),
        ...(rects.length > 0 ? { mask: rects } : {}),
      });
    },
    clickAt: (x: number, y: number, options: ClickAtOptions = {}) =>
      at(
        {
          kind: "click",
          x,
          y,
          ...(options.button ? { button: options.button } : {}),
          ...(options.clickCount ? { clickCount: options.clickCount } : {}),
          ...(options.modifiers ? { modifiers: [...options.modifiers] } : {}),
        },
        false,
      ),
    typeAt: (x: number, y: number, text: TextOrSecret) => at({ kind: "type", x, y, text }, isSecret(text)),
  };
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
  const tracker = secretTracker(observe?.(target.id));
  const onAction = tracker.observe;
  return {
    target,
    ...coordinateApi(web, driverId, target.id, mask, tracker),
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
  const { driverId: _id, driverOptions, ...common } = options;
  void _id;
  const target = await desktop.launchApp(app, { ...driverOptions, ...common });
  const tracker = secretTracker(observe?.(target.id));
  const onAction = tracker.observe;
  return {
    target,
    ...coordinateApi(desktop, driverId, target.id, mask, tracker),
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
