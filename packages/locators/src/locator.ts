import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  ParsedSelector,
  TextOrSecret,
  UiNode,
  WaitForState,
} from "@taskwright/protocol";
import { isActionable, matchSelector } from "./matcher.js";
import { parseSelector } from "./parser.js";

export type { WaitForState };

export interface LocatorOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  strict?: boolean;
}

export interface WaitForOptions extends LocatorOptions {
  /** Element state to wait for (default: `"visible"`). */
  state?: WaitForState;
  /** Substring or RegExp that the element's text (`value ?? name`) must match. */
  hasText?: string | RegExp;
}

export class LocatorTimeoutError extends Error {
  constructor(
    public readonly selector: string,
    public readonly timeoutMs: number,
    public readonly reason: string,
  ) {
    super(`Locator "${selector}" timed out after ${timeoutMs}ms: ${reason}`);
    this.name = "LocatorTimeoutError";
  }
}

export class StrictModeViolationError extends Error {
  constructor(
    public readonly selector: string,
    public readonly matchCount: number,
  ) {
    super(
      `Strict mode violation: locator "${selector}" resolved to ${matchCount} elements (narrow the selector or use .nth(i))`,
    );
    this.name = "StrictModeViolationError";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nodeMatchesText(node: UiNode, hasText: string | RegExp): boolean {
  const candidates = [node.value, node.name].filter((s): s is string => typeof s === "string");
  return candidates.some((text) => (typeof hasText === "string" ? text.includes(hasText) : hasText.test(text)));
}

function formatHasText(hasText: string | RegExp | undefined): string {
  if (hasText === undefined) return "";
  return ` matching ${typeof hasText === "string" ? JSON.stringify(hasText) : String(hasText)}`;
}

/**
 * Playwright-style chained locator over any Taskwright `DriverProvider`.
 * Handles auto-wait, actionability checks (visible & enabled), and
 * transparent `STALE_REF` retries within the timeout budget.
 */
export class Locator {
  readonly parsed: ParsedSelector;
  private readonly defaultTimeoutMs: number;
  private readonly defaultPollIntervalMs: number;
  private readonly defaultStrict: boolean;

  constructor(
    private readonly driver: DriverProvider,
    private readonly targetId: string,
    selector: string | ParsedSelector,
    opts: LocatorOptions = {},
  ) {
    this.parsed = typeof selector === "string" ? parseSelector(selector) : selector;
    this.defaultTimeoutMs = opts.timeoutMs ?? 5_000;
    this.defaultPollIntervalMs = opts.pollIntervalMs ?? 50;
    this.defaultStrict = opts.strict ?? true;
  }

  get selector(): string {
    return this.parsed.raw;
  }

  locator(subSelector: string): Locator {
    const combined = `${this.parsed.raw} >> ${subSelector.trim()}`;
    return new Locator(this.driver, this.targetId, combined, {
      timeoutMs: this.defaultTimeoutMs,
      pollIntervalMs: this.defaultPollIntervalMs,
      strict: this.defaultStrict,
    });
  }

  nth(index: number): Locator {
    return this.locator(`nth=${index}`);
  }

  first(): Locator {
    return this.nth(0);
  }

  private async queryOnce(): Promise<UiNode[]> {
    if (this.driver.capabilities.nativeQueryPushdown && this.driver.query) {
      const pushed = await this.driver.query(this.targetId, this.parsed);
      if (pushed !== undefined) return pushed; // otherwise: no native equivalent, match a snapshot below
    }
    const snap = await this.driver.snapshot(this.targetId);
    return matchSelector(snap.root, this.parsed);
  }

  async count(): Promise<number> {
    const matches = await this.queryOnce();
    return matches.length;
  }

  async isVisible(): Promise<boolean> {
    const matches = await this.queryOnce();
    const first = matches[0];
    return first !== undefined && first.states.visible;
  }

  /**
   * Waits until the element reaches `state` (`"visible"` by default, or `"hidden"`, `"attached"`, `"detached"`)
   * and, when `hasText` is given, matches that substring or RegExp. Delegates to the driver's native `waitFor`
   * when `nativeQueryPushdown` is enabled; otherwise polls snapshots.
   */
  async waitFor(opts: WaitForOptions = {}): Promise<void> {
    const state: WaitForState = opts.state ?? "visible";
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const pollIntervalMs = opts.pollIntervalMs ?? this.defaultPollIntervalMs;
    const strict = opts.strict ?? this.defaultStrict;
    const hasTextDesc = formatHasText(opts.hasText);

    if (this.driver.capabilities.nativeQueryPushdown && this.driver.waitFor && strict) {
      try {
        const handled = await this.driver.waitFor(this.targetId, this.parsed, {
          state,
          ...(opts.hasText !== undefined ? { hasText: opts.hasText } : {}),
          timeoutMs,
        });
        if (handled) return;
      } catch (err) {
        if (err instanceof LocatorTimeoutError || err instanceof StrictModeViolationError) {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (message.toLowerCase().includes("strict mode violation")) {
          const countMatch = /resolved to (\d+) elements/.exec(message);
          throw new StrictModeViolationError(this.parsed.raw, countMatch?.[1] ? Number(countMatch[1]) : 2);
        }
        if (message.toLowerCase().includes("timeout") || (err instanceof Error && err.name === "TimeoutError")) {
          throw new LocatorTimeoutError(
            this.parsed.raw,
            timeoutMs,
            `waiting for state "${state}"${hasTextDesc} timed out`,
          );
        }
        throw err;
      }
    }

    const deadline = Date.now() + timeoutMs;
    let lastReason = `waiting for state "${state}"${hasTextDesc}`;

    while (true) {
      const rawMatches = await this.queryOnce();
      const matches =
        opts.hasText !== undefined
          ? rawMatches.filter((n) => nodeMatchesText(n, opts.hasText as string | RegExp))
          : rawMatches;

      if (state === "detached") {
        if (matches.length === 0) return;
        lastReason = `waiting for state "detached"${hasTextDesc}: element "${matches[0]?.ref}" is still attached`;
      } else if (state === "hidden") {
        if (matches.length === 0) return;
        if (matches.length > 1 && strict) {
          throw new StrictModeViolationError(this.parsed.raw, matches.length);
        }
        const candidate = matches[0];
        if (candidate && !candidate.states.visible) return;
        lastReason = `waiting for state "hidden"${hasTextDesc}: element "${candidate?.ref}" is still visible`;
      } else if (state === "attached") {
        if (matches.length > 1 && strict) {
          throw new StrictModeViolationError(this.parsed.raw, matches.length);
        }
        if (matches.length > 0) return;
        lastReason = `waiting for state "attached"${hasTextDesc}: no matching element found`;
      } else {
        // state === "visible"
        if (matches.length > 1 && strict) {
          throw new StrictModeViolationError(this.parsed.raw, matches.length);
        }
        const candidate = matches[0];
        if (candidate && candidate.states.visible) return;
        lastReason = candidate
          ? `waiting for state "visible"${hasTextDesc}: element "${candidate.ref}" is not visible`
          : `waiting for state "visible"${hasTextDesc}: no matching element found`;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new LocatorTimeoutError(this.parsed.raw, timeoutMs, lastReason);
      }
      await delay(Math.min(pollIntervalMs, remaining));
    }
  }

  /**
   * Auto-waits until a matching node is found (and actionable if
   * `actionKind` is specified).
   */
  async resolve(opts: LocatorOptions & { actionKind?: ActionRequest["kind"] } = {}): Promise<UiNode> {
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const pollIntervalMs = opts.pollIntervalMs ?? this.defaultPollIntervalMs;
    const strict = opts.strict ?? this.defaultStrict;
    const deadline = Date.now() + timeoutMs;
    let lastReason = "no matching element found";

    while (true) {
      const matches = await this.queryOnce();

      if (matches.length > 1 && strict) {
        throw new StrictModeViolationError(this.parsed.raw, matches.length);
      }

      const candidate = matches[0];
      if (candidate) {
        if (opts.actionKind === undefined || isActionable(candidate, opts.actionKind)) {
          return candidate;
        }
        lastReason = !candidate.states.visible
          ? `element "${candidate.ref}" is not visible`
          : `element "${candidate.ref}" is disabled`;
      } else {
        lastReason = "no matching element found";
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new LocatorTimeoutError(this.parsed.raw, timeoutMs, lastReason);
      }
      await delay(Math.min(pollIntervalMs, remaining));
    }
  }

  /**
   * Resolves the target with auto-wait + actionability, executes the action,
   * and transparently re-snapshots & retries on `STALE_REF` or
   * `ELEMENT_NOT_ACTIONABLE` until the timeout expires.
   */
  async perform(action: ActionRequest, opts: LocatorOptions = {}): Promise<ActionResult> {
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const pollIntervalMs = opts.pollIntervalMs ?? this.defaultPollIntervalMs;
    const strict = opts.strict ?? this.defaultStrict;
    const deadline = Date.now() + timeoutMs;
    let lastReason = "action did not complete";

    while (true) {
      const remainingBeforeResolve = Math.max(0, deadline - Date.now());
      const node = await this.resolve({
        timeoutMs: remainingBeforeResolve,
        pollIntervalMs,
        strict,
        actionKind: action.kind,
      });

      const result = await this.driver.perform(this.targetId, node.ref, action);
      if (result.ok) {
        return result;
      }

      const shouldRetry =
        result.error.code === "STALE_REF" || (result.error.code === "ELEMENT_NOT_ACTIONABLE" && result.error.retryable);

      if (!shouldRetry) {
        return result;
      }

      lastReason = `${result.error.code}: ${result.error.message}`;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new LocatorTimeoutError(this.parsed.raw, timeoutMs, lastReason);
      }
      await delay(Math.min(pollIntervalMs, remaining));
    }
  }

  click(opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "click" }, opts);
  }

  fill(value: TextOrSecret, opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "fill", value, clear: true }, opts);
  }

  type(text: TextOrSecret, opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "type", text }, opts);
  }

  press(key: string, opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "press", key }, opts);
  }

  select(value: string, opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "select", value }, opts);
  }

  check(checked = true, opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "check", checked }, opts);
  }

  hover(opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "hover" }, opts);
  }

  focus(opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "focus" }, opts);
  }

  read(property: "text" | "value" | "name" | "checked" = "text", opts?: LocatorOptions): Promise<ActionResult> {
    return this.perform({ kind: "read", property }, opts);
  }
}

export function createLocator(
  driver: DriverProvider,
  targetId: string,
  selector: string | ParsedSelector,
  opts?: LocatorOptions,
): Locator {
  return new Locator(driver, targetId, selector, opts);
}
