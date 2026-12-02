// SPDX-License-Identifier: Apache-2.0
// Flow-facing locators. They wrap @taskwright/locators (auto-wait, strictness, stale-ref retry) and THROW when an
// action fails, like Playwright: a flow must never carry on after a click that did not happen.

import { createLocator } from "@taskwright/locators";
import type { Locator as EngineLocator, LocatorOptions } from "@taskwright/locators";
import type { ActionError, ActionRequest, ActionResult, DriverProvider, TextOrSecret } from "@taskwright/protocol";

export type { LocatorOptions };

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
  ) {}

  /** The selector this locator resolves, e.g. `role=button[name='Save']`. */
  get selector(): string {
    return this.engine.selector;
  }

  /** A locator for elements matching `selector` inside this one. */
  locator(selector: string): Locator {
    return new Locator(this.engine.locator(selector), this.mask);
  }

  nth(index: number): Locator {
    return new Locator(this.engine.nth(index), this.mask);
  }

  first(): Locator {
    return new Locator(this.engine.first(), this.mask);
  }

  /** How many elements match now (no waiting). */
  count(): Promise<number> {
    return this.engine.count();
  }

  /** Whether a matching element is visible now (no waiting). Useful in `check` and `postCondition`. */
  isVisible(): Promise<boolean> {
    return this.engine.isVisible();
  }

  async click(options?: LocatorOptions): Promise<void> {
    await this.act("click", this.engine.click(options));
  }

  /** Replaces the element's value. Pass `ctx.secrets.ref(name)` for secrets: the driver injects the value. */
  async fill(value: TextOrSecret, options?: LocatorOptions): Promise<void> {
    await this.act("fill", this.engine.fill(value, options));
  }

  async type(text: TextOrSecret, options?: LocatorOptions): Promise<void> {
    await this.act("type", this.engine.type(text, options));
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

  /** Reads the element's text (default), value, name or checked state. */
  async read(property: "text" | "value" | "name" | "checked" = "text", options?: LocatorOptions): Promise<unknown> {
    return this.act("read", this.engine.read(property, options));
  }

  private async act(action: ActionRequest["kind"], pending: Promise<ActionResult>): Promise<unknown> {
    let result: ActionResult;
    try {
      result = await pending;
    } catch (error) {
      throw maskError(error, this.mask); // e.g. LocatorTimeoutError, whose message carries the selector
    }
    if (!result.ok) throw new ActionFailedError(this.selector, action, result.error, this.mask);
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
): Locator {
  return new Locator(createLocator(driver, targetId, selector, options), mask);
}
