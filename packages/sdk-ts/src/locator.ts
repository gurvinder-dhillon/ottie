// SPDX-License-Identifier: Apache-2.0
// Flow-facing locators. They wrap @taskwright/locators (auto-wait, strictness, stale-ref retry) and THROW when an
// action fails, like Playwright: a flow must never carry on after a click that did not happen.

import { performance } from "node:perf_hooks";
import { createLocator } from "@taskwright/locators";
import type {
  Locator as EngineLocator,
  LocatorHooks,
  LocatorOptions,
  WaitForOptions,
  WaitForState,
} from "@taskwright/locators";
import type {
  ActionError,
  ActionRequest,
  ActionResult,
  DriverProvider,
  Rect,
  TextOrSecret,
} from "@taskwright/protocol";
import { callerLocation, markInternal } from "./location.js";

markInternal(import.meta.url);

function isSecret(value: TextOrSecret): boolean {
  return typeof value === "object" && value !== null && "$secret" in value;
}

export type { LocatorOptions, WaitForOptions, WaitForState };

/** @internal */
export interface LocatorActionRecord {
  readonly action: ActionRequest["kind"];
  readonly selector: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly error?: string;
  readonly errorCode?: string;
  /** Where the flow called the action (PH1-T09). */
  readonly location?: string;
  /** The action typed a secret reference into the element. */
  readonly secret?: boolean;
}

/** @internal */
export type LocatorActionObserver = (record: LocatorActionRecord) => void | Promise<void>;

/** An action on an element failed (not found in time, not actionable, unsupported, …). */
export class ActionFailedError extends Error {
  readonly code: ActionError["code"];
  readonly retryable: boolean;

  /** @internal */
  constructor(
    readonly selector: string,
    readonly action: ActionRequest["kind"],
    error: ActionError,
    mask: (text: string) => string,
  ) {
    super(mask(`${action} on "${selector}" failed: ${error.code}: ${error.message}`));
    this.name = "ActionFailedError";
    this.code = error.code;
    this.retryable = error.retryable;
  }
}

/** A lazy handle to elements on a target; nothing is resolved until an action or query runs. */
export class Locator {
  /** @internal */
  constructor(
    private readonly engine: EngineLocator,
    private readonly mask: (text: string) => string,
    private readonly onAction?: LocatorActionObserver,
  ) {}

  /** The selector this locator resolves, e.g. `role=button[name='Save']`. */
  get selector(): string {
    return this.engine.selector;
  }

  /** A locator for elements matching `selector` inside this one. */
  locator(selector: string): Locator {
    return new Locator(this.engine.locator(selector), this.mask, this.onAction);
  }

  nth(index: number): Locator {
    return new Locator(this.engine.nth(index), this.mask, this.onAction);
  }

  first(): Locator {
    return new Locator(this.engine.first(), this.mask, this.onAction);
  }

  /** How many elements match now (no waiting). */
  count(): Promise<number> {
    return this.engine.count();
  }

  /** Whether a matching element is visible now (no waiting). Useful in `check` and `postCondition`. */
  isVisible(): Promise<boolean> {
    return this.engine.isVisible();
  }

  /**
   * Waits until the element reaches `state` (`"visible"` by default, or `"hidden"`, `"attached"`, `"detached"`)
   * and, when `hasText` is given, matches that substring or RegExp. On web targets it delegates to Playwright's
   * `locator.waitFor`; on desktop drivers it polls snapshots.
   */
  async waitFor(options?: WaitForOptions): Promise<void> {
    try {
      await this.engine.waitFor(options);
    } catch (error) {
      throw maskError(error, this.mask);
    }
  }

  async click(options?: LocatorOptions): Promise<void> {
    await this.act("click", this.engine.click(options));
  }

  /** Replaces the element's value. Pass `ctx.secrets.ref(name)` for secrets: the driver injects the value. */
  async fill(value: TextOrSecret, options?: LocatorOptions): Promise<void> {
    await this.act("fill", this.engine.fill(value, options), isSecret(value));
  }

  async type(text: TextOrSecret, options?: LocatorOptions): Promise<void> {
    await this.act("type", this.engine.type(text, options), isSecret(text));
  }

  async press(key: string, options?: LocatorOptions): Promise<void> {
    await this.act("press", this.engine.press(key, options));
  }

  async select(value: string, options?: LocatorOptions): Promise<void> {
    await this.act("select", this.engine.select(value, options));
  }

  async check(checked = true, options?: LocatorOptions): Promise<void> {
    await this.act("check", this.engine.check(checked, options));
  }

  async hover(options?: LocatorOptions): Promise<void> {
    await this.act("hover", this.engine.hover(options));
  }

  async focus(options?: LocatorOptions): Promise<void> {
    await this.act("focus", this.engine.focus(options));
  }

  /**
   * The element's text as the driver's snapshot shows it (its value, else its name). It waits for the element like
   * an action does, but performs no driver action, so it works for labels that have no interactive handle.
   */
  async textContent(options?: LocatorOptions): Promise<string> {
    try {
      const node = await this.engine.resolve(options);
      return String(node.value ?? node.name ?? "");
    } catch (error) {
      throw maskError(error, this.mask);
    }
  }

  /**
   * The element's bounds in the target's coordinates (CSS pixels for a page, points for a window), or `undefined` if
   * the driver reports none. Waits for the element like `textContent`. Used to mask it in a screenshot (PH1-T07).
   */
  async boundingBox(options?: LocatorOptions): Promise<Rect | undefined> {
    try {
      return (await this.engine.resolve(options)).bounds;
    } catch (error) {
      throw maskError(error, this.mask);
    }
  }

  /** Reads the element's text (default), value, name or checked state. */
  async read(property: "text" | "value" | "name" | "checked" = "text", options?: LocatorOptions): Promise<unknown> {
    return this.act("read", this.engine.read(property, options));
  }

  private async act(action: ActionRequest["kind"], pending: Promise<ActionResult>, secret = false): Promise<unknown> {
    const location = this.onAction ? callerLocation() : undefined; // before any await: the caller is on the stack
    const extra = { ...(location ? { location } : {}), ...(secret ? { secret } : {}) };
    const started = performance.now();
    const safeSelector = this.mask(this.selector);
    let result: ActionResult;
    try {
      result = await pending;
    } catch (error) {
      const masked = maskError(error, this.mask);
      const durationMs = Number((performance.now() - started).toFixed(2));
      await this.onAction?.({
        action,
        selector: safeSelector,
        ok: false,
        durationMs,
        error: masked instanceof Error ? masked.message : String(masked),
        ...extra,
      });
      throw masked; // e.g. LocatorTimeoutError, whose message carries the selector
    }
    const durationMs =
      result.durationMs !== undefined ? result.durationMs : Number((performance.now() - started).toFixed(2));
    if (!result.ok) {
      const failed = new ActionFailedError(this.selector, action, result.error, this.mask);
      await this.onAction?.({
        action,
        selector: safeSelector,
        ok: false,
        durationMs,
        error: failed.message,
        errorCode: result.error.code,
        ...extra,
      });
      throw failed;
    }
    await this.onAction?.({
      action,
      selector: safeSelector,
      ok: true,
      durationMs,
      ...extra,
    });
    return result.value;
  }
}

/** @internal Masks secret values in an error's message and stack, in place (Threat Model T1). */
export function maskError(error: unknown, mask: (text: string) => string): unknown {
  if (error instanceof Error) {
    error.message = mask(error.message);
    if (error.stack) error.stack = mask(error.stack);
    return error;
  }
  return new Error(mask(String(error)));
}

/** @internal */
export function locatorOn(
  driver: DriverProvider,
  targetId: string,
  selector: string,
  mask: (text: string) => string,
  options?: LocatorOptions,
  onAction?: LocatorActionObserver,
  hooks?: LocatorHooks,
): Locator {
  return new Locator(createLocator(driver, targetId, selector, options, hooks), mask, onAction);
}
