import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  ParsedSelector,
  TextOrSecret,
  UiNode,
} from "@taskwright/protocol";
import { isActionable, matchSelector } from "./matcher.js";
import { parseSelector } from "./parser.js";

export interface LocatorOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  strict?: boolean;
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
