import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  ParsedSelector,
  PluginActionEvent,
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
  /** Use the driver's native query when it has one (default true). Off, every resolution matches a snapshot. */
  pushdown?: boolean;
  /**
   * Healing (PH1-T03): once the selector has matched nothing for `afterMs` (default: a quarter of the timeout, at most
   * one second), `find` gets a fresh snapshot and may return the node to use instead. It runs once per poll.
   */
  heal?: LocatorHeal;
  /** Called with the node an action or wait resolved, and the snapshot it came from (absent for native queries). */
  onResolved?: (node: UiNode, root: UiNode | undefined) => void | Promise<void>;
}

export interface LocatorHooks {
  beforeAction?(event: PluginActionEvent): Promise<void> | void;
  performAction?(
    event: PluginActionEvent,
    perform: (event: PluginActionEvent) => Promise<ActionResult>,
  ): Promise<{ event: PluginActionEvent; result: ActionResult }>;
  afterAction?(event: PluginActionEvent, result: ActionResult): Promise<void> | void;
  onTargetNotFound?(targetId: string, selector: ParsedSelector): Promise<void> | void;
}

export interface LocatorHeal {
  readonly afterMs?: number;
  find(root: UiNode): UiNode | undefined | Promise<UiNode | undefined>;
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
  private readonly opts: LocatorOptions;
  /** The snapshot the last `queryOnce` matched against, if it used one. */
  private lastRoot: UiNode | undefined;

  constructor(
    private readonly driver: DriverProvider,
    private readonly targetId: string,
    selector: string | ParsedSelector,
    opts: LocatorOptions = {},
    private readonly hooks?: LocatorHooks,
  ) {
    this.parsed = typeof selector === "string" ? parseSelector(selector) : selector;
    this.defaultTimeoutMs = opts.timeoutMs ?? 5_000;
    this.defaultPollIntervalMs = opts.pollIntervalMs ?? 50;
    this.defaultStrict = opts.strict ?? true;
    this.opts = opts;
  }

  get selector(): string {
    return this.parsed.raw;
  }

  locator(subSelector: string): Locator {
    const combined = `${this.parsed.raw} >> ${subSelector.trim()}`;
    // Healing and recording are tied to one selector's lockfile entry, so a derived locator does not inherit them.
    const inherited: LocatorOptions = { ...this.opts };
    delete inherited.heal;
    delete inherited.onResolved;
    return new Locator(
      this.driver,
      this.targetId,
      combined,
      {
        ...inherited,
        timeoutMs: this.defaultTimeoutMs,
        pollIntervalMs: this.defaultPollIntervalMs,
        strict: this.defaultStrict,
      },
      this.hooks,
    );
  }

  nth(index: number): Locator {
    return this.locator(`nth=${index}`);
  }

  first(): Locator {
    return this.nth(0);
  }

  private async queryOnce(): Promise<UiNode[]> {
    this.lastRoot = undefined;
    if (this.opts.pushdown !== false && this.driver.capabilities.nativeQueryPushdown && this.driver.query) {
      const pushed = await this.driver.query(this.targetId, this.parsed);
      if (pushed !== undefined) return pushed; // otherwise: no native equivalent, match a snapshot below
    }
    const snap = await this.driver.snapshot(this.targetId);
    this.lastRoot = snap.root;
    return matchSelector(snap.root, this.parsed);
  }

  /** Asks the heal hook for a replacement once the selector has matched nothing for long enough. */
  private async tryHeal(started: number, timeoutMs: number): Promise<UiNode | undefined> {
    const heal = this.opts.heal;
    if (!heal) return undefined;
    const afterMs = heal.afterMs ?? Math.min(1_000, Math.floor(timeoutMs / 4));
    if (Date.now() - started < afterMs) return undefined;
    const root = this.lastRoot ?? (await this.driver.snapshot(this.targetId)).root;
    return heal.find(root);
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

    if (this.opts.pushdown !== false && this.driver.capabilities.nativeQueryPushdown && this.driver.waitFor && strict) {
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
        if (matches.length === 0) await this.hooks?.onTargetNotFound?.(this.targetId, this.parsed);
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
    const started = Date.now();
    const deadline = started + timeoutMs;
    let lastReason = "no matching element found";

    while (true) {
      const matches = await this.queryOnce();

      if (matches.length > 1 && strict) {
        throw new StrictModeViolationError(this.parsed.raw, matches.length);
      }

      const candidate = matches[0] ?? (await this.tryHeal(started, timeoutMs));
      if (candidate) {
        if (opts.actionKind === undefined || isActionable(candidate, opts.actionKind)) {
          await this.opts.onResolved?.(candidate, this.lastRoot);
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
        if (!candidate) await this.hooks?.onTargetNotFound?.(this.targetId, this.parsed);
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

      const event: PluginActionEvent = {
        targetId: this.targetId,
        ref: node.ref,
        ...(node.name !== undefined ? { targetName: node.name } : {}),
        action,
      };
      await this.hooks?.beforeAction?.(event);
      const dispatched = this.hooks?.performAction
        ? await this.hooks.performAction(event, (current) =>
            this.driver.perform(current.targetId, current.ref, current.action),
          )
        : { event, result: await this.driver.perform(this.targetId, node.ref, action) };
      const { result } = dispatched;
      await this.hooks?.afterAction?.(dispatched.event, result);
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
  hooks?: LocatorHooks,
): Locator {
  return new Locator(driver, targetId, selector, opts, hooks);
}
