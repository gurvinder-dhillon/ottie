// SPDX-License-Identifier: Apache-2.0
// One authoring session: look at an allow-listed page or app (`snapshot`) and try one step on it (`try`), without
// journaling. The MCP server's `snapshot` and `try_step` tools and the CLI's `ottie snapshot` and `ottie try` are thin
// wrappers around it (#225), so both enforce the same allow-list (Threat Model T2) and return the same compact,
// untrusted-framed snapshot (Threat Model T3).

import type { OttieKernel } from "@ottie-ai/core";
import { createLocator } from "@ottie-ai/locators";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SecretRef,
  TargetDescriptor,
  UiNode,
} from "@ottie-ai/protocol";
import { TargetAllowList } from "./allowlist.js";
import type { TargetAllowListOptions } from "./allowlist.js";
import { formatCompactSnapshot, resolveShortRef } from "./snapshot.js";
import type { CompactSnapshot, CompactSnapshotStats } from "./snapshot.js";

export interface AuthoringSessionOptions extends TargetAllowListOptions {
  /** Kernel with drivers loaded. */
  readonly kernel: OttieKernel;
  /** Web driver id (default: `"playwright"`). */
  readonly webDriverId?: string;
  /** Desktop driver id (default: `"provider-agent-desktop"`). */
  readonly desktopDriverId?: string;
}

export interface SnapshotArgs {
  /** Existing allow-listed target ID. */
  readonly targetId?: string | undefined;
  /** Allow-listed URL to open (or navigate to, when `targetId` is given). */
  readonly url?: string | undefined;
  /** Allow-listed desktop app name or bundle ID to launch (never attached to). */
  readonly app?: string | undefined;
  /** Display app name when `app` is a bundle ID. */
  readonly appName?: string | undefined;
  readonly skeleton?: boolean | undefined;
  /** Short ref (`e3`) or provider ref to drill into. */
  readonly rootRef?: string | undefined;
  readonly maxDepth?: number | undefined;
  readonly maxNodes?: number | undefined;
}

export interface SnapshotOutput {
  readonly targetId: string;
  /** The target's kind: `web`, `desktop`, … */
  readonly surface: string;
  readonly snapshotId: string;
  readonly stats: CompactSnapshotStats;
  /** The framed snapshot text, secrets masked. */
  readonly snapshot: string;
}

export const TRY_ACTIONS = ["click", "fill", "type", "press", "select", "check", "hover", "focus", "read"] as const;
export type TryAction = (typeof TRY_ACTIONS)[number];
export const READ_PROPERTIES = ["text", "value", "name", "checked"] as const;
export type ReadProperty = (typeof READ_PROPERTIES)[number];

export interface TryStepArgs {
  readonly targetId: string;
  readonly action: TryAction;
  /** Short ref from the latest snapshot (`e4`) or provider ref. */
  readonly ref?: string | undefined;
  /** Ottie selector (`id=invoice-number`, `role=button[name='Post']`). */
  readonly selector?: string | undefined;
  readonly value?: string | SecretRef | undefined;
  readonly key?: string | undefined;
  readonly checked?: boolean | undefined;
  readonly property?: ReadProperty | undefined;
  readonly timeoutMs?: number | undefined;
}

/** What one tried step did. `journaled` is always false: a tried step leaves no record in the journal. */
export interface TryStepOutput {
  readonly ok: boolean;
  readonly targetId: string;
  readonly action: TryAction;
  readonly journaled: false;
  readonly durationMs?: number;
  readonly value?: unknown;
  readonly error?: { readonly code?: string; readonly message: string; readonly [key: string]: unknown };
}

interface WebCapableDriver extends DriverProvider {
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate?(targetId: string, url: string): Promise<void>;
}

interface DesktopCapableDriver extends DriverProvider {
  launchApp(app: string, opts?: Record<string, unknown>): Promise<TargetDescriptor>;
  closeApp(targetId: string, opts?: { force?: boolean }): Promise<void>;
}

function isWebCapable(driver: DriverProvider | undefined): driver is WebCapableDriver {
  return (
    driver !== undefined &&
    typeof (driver as unknown as Record<string, unknown>)["openPage"] === "function" &&
    typeof (driver as unknown as Record<string, unknown>)["closePage"] === "function"
  );
}

function isDesktopCapable(driver: DriverProvider | undefined): driver is DesktopCapableDriver {
  return (
    driver !== undefined &&
    typeof (driver as unknown as Record<string, unknown>)["launchApp"] === "function" &&
    typeof (driver as unknown as Record<string, unknown>)["closeApp"] === "function"
  );
}

function findUiNodeByRef(root: UiNode, ref: string): UiNode | undefined {
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.ref === ref) return cur;
    if (cur.children) {
      for (const ch of cur.children) stack.push(ch);
    }
  }
  return undefined;
}

function buildActionRequest(args: TryStepArgs): ActionRequest {
  switch (args.action) {
    case "click":
      return { kind: "click" };
    case "fill":
      if (args.value === undefined) throw new Error('try action "fill" requires a value');
      return { kind: "fill", value: args.value };
    case "type":
      if (args.value === undefined) throw new Error('try action "type" requires a value');
      return { kind: "type", text: args.value };
    case "press":
      if (!args.key) throw new Error('try action "press" requires a key');
      return { kind: "press", key: args.key };
    case "select":
      if (typeof args.value !== "string") throw new Error('try action "select" requires a string value');
      return { kind: "select", value: args.value };
    case "check":
      return { kind: "check", checked: args.checked ?? true };
    case "hover":
      return { kind: "hover" };
    case "focus":
      return { kind: "focus" };
    case "read":
      return { kind: "read", ...(args.property ? { property: args.property } : {}) };
  }
}

/**
 * The authoring tools' shared state: the allow-list, the targets this session opened (closed by `dispose`), and the
 * latest snapshot of each target, so short refs (`e4`) resolve.
 */
export class AuthoringSession {
  /** Session target allow-list (Threat Model T2). */
  readonly allowList: TargetAllowList;
  readonly webDriverId: string;
  readonly desktopDriverId: string;
  private readonly kernel: OttieKernel;
  private readonly lastSnapshots = new Map<string, CompactSnapshot>();
  private readonly targetDrivers = new Map<string, DriverProvider>();
  private readonly openedWebTargets = new Set<string>();
  private readonly openedDesktopTargets = new Set<string>();
  private disposed = false;

  constructor(options: AuthoringSessionOptions) {
    this.kernel = options.kernel;
    this.webDriverId = options.webDriverId ?? "playwright";
    this.desktopDriverId = options.desktopDriverId ?? "provider-agent-desktop";
    this.allowList = new TargetAllowList(options);
  }

  /** Masks every secret value the kernel knows of (Threat Model T1). */
  mask(text: string): string {
    return this.kernel.masker.maskString(text);
  }

  /** The web pages and desktop apps this session opened and has not closed. */
  openTargets(): { readonly web: readonly string[]; readonly desktop: readonly string[] } {
    return { web: [...this.openedWebTargets], desktop: [...this.openedDesktopTargets] };
  }

  private async findDriverAndTarget(targetId: string): Promise<{ driver: DriverProvider; target: TargetDescriptor }> {
    const cachedDriver = this.targetDrivers.get(targetId);
    if (cachedDriver) {
      const target = (await cachedDriver.listTargets()).find((t) => t.id === targetId);
      if (target) return { driver: cachedDriver, target };
    }
    for (const id of [this.webDriverId, this.desktopDriverId]) {
      const driver = this.kernel.getDriver(id);
      if (!driver) continue;
      const target = (await driver.listTargets()).find((t) => t.id === targetId);
      if (target) {
        this.targetDrivers.set(targetId, driver);
        return { driver, target };
      }
    }
    throw new Error(`Target "${targetId}" not found on any loaded driver`);
  }

  /** A compact, untrusted-framed snapshot with short refs of an allow-listed URL, app or open target. */
  async snapshot(args: SnapshotArgs): Promise<SnapshotOutput> {
    const { allowList, kernel } = this;
    let driver: DriverProvider;
    let target: TargetDescriptor;

    if (args.url) {
      allowList.assertUrlAllowed(args.url);
      const webDriver = kernel.getDriver(this.webDriverId);
      if (!isWebCapable(webDriver)) {
        throw new Error(`Web driver "${this.webDriverId}" with openPage() is not loaded in the kernel`);
      }
      if (args.targetId) {
        const found = await this.findDriverAndTarget(args.targetId);
        allowList.assertTargetAllowed(found.target);
        if (webDriver.navigate) await webDriver.navigate(args.targetId, args.url);
        driver = found.driver;
        target = { ...found.target, url: args.url };
      } else {
        target = await webDriver.openPage(args.url);
        this.openedWebTargets.add(target.id);
        this.targetDrivers.set(target.id, webDriver);
        allowList.allowTargetId(target.id);
        driver = webDriver;
      }
    } else if (args.app) {
      allowList.assertAppAllowed(args.app, args.appName);
      const desktopDriver = kernel.getDriver(this.desktopDriverId);
      if (!isDesktopCapable(desktopDriver)) {
        throw new Error(`Desktop driver "${this.desktopDriverId}" with launchApp() is not loaded in the kernel`);
      }
      // Desktop automation safety (AGENTS.md rule 7): launch a fresh instance, never attach; closed by dispose().
      target = await desktopDriver.launchApp(args.app, {
        ...(args.appName ? { appName: args.appName } : {}),
        forceCloseOnDispose: true,
      });
      this.openedDesktopTargets.add(target.id);
      this.targetDrivers.set(target.id, desktopDriver);
      allowList.allowTargetId(target.id);
      driver = desktopDriver;
    } else if (args.targetId) {
      const found = await this.findDriverAndTarget(args.targetId);
      allowList.assertTargetAllowed(found.target);
      driver = found.driver;
      target = found.target;
    } else {
      throw new Error('snapshot requires "url", "app", or "targetId"');
    }

    let providerRootRef: string | undefined;
    let drillRefToSubtree: string | undefined;
    if (args.rootRef) {
      const prev = this.lastSnapshots.get(target.id);
      const prevNode = prev ? resolveShortRef(prev, args.rootRef) : undefined;
      if (prevNode) {
        drillRefToSubtree = prevNode.ref;
        const nativeRef = prevNode.nativeAttrs?.["nativeRef"];
        if (typeof nativeRef === "string" && nativeRef.length > 0) providerRootRef = prevNode.ref;
      } else {
        providerRootRef = args.rootRef;
        drillRefToSubtree = args.rootRef;
      }
    }

    const rawSnap = await driver.snapshot(target.id, {
      ...(args.skeleton !== undefined ? { skeleton: args.skeleton } : {}),
      ...(providerRootRef !== undefined ? { rootRef: providerRootRef } : {}),
      ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
    });
    const effectiveSnap =
      drillRefToSubtree && rawSnap.root.ref !== drillRefToSubtree
        ? { snapshotId: rawSnap.snapshotId, root: findUiNodeByRef(rawSnap.root, drillRefToSubtree) ?? rawSnap.root }
        : rawSnap;

    const compact = formatCompactSnapshot(effectiveSnap, {
      targetId: target.id,
      surface: target.kind,
      ...(args.skeleton !== undefined ? { skeleton: args.skeleton } : {}),
      ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
      ...(args.maxNodes !== undefined ? { maxNodes: args.maxNodes } : {}),
    });
    this.lastSnapshots.set(target.id, compact);

    return {
      targetId: target.id,
      surface: target.kind,
      snapshotId: compact.snapshotId,
      stats: compact.stats,
      snapshot: this.mask(compact.text),
    };
  }

  /**
   * Tries one action on an allow-listed target, by short ref or selector. It never touches the journal (no run, no
   * steps), but it really acts: callers must never use it on a control that submits, saves, sends, pays or deletes.
   */
  async tryStep(args: TryStepArgs): Promise<TryStepOutput> {
    if (!args.ref && !args.selector) throw new Error('try requires either a "ref" or a "selector"');

    // Threat Model T2: verify the target is allow-listed before acting.
    const { driver, target } = await this.findDriverAndTarget(args.targetId);
    this.allowList.assertTargetAllowed(target);

    let result: ActionResult;
    if (args.selector) {
      const locator = createLocator(driver, target.id, args.selector, {
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      });
      const request = buildActionRequest(args);
      switch (request.kind) {
        case "click":
          result = await locator.click();
          break;
        case "fill":
          result = await locator.fill(request.value);
          break;
        case "type":
          result = await locator.type(request.text);
          break;
        case "press":
          result = await locator.press(request.key);
          break;
        case "select":
          result = await locator.select(request.value);
          break;
        case "check":
          result = await locator.check(request.checked);
          break;
        case "hover":
          result = await locator.hover();
          break;
        case "focus":
          result = await locator.focus();
          break;
        case "read":
          result = await locator.read(request.property ?? "text");
          break;
        default:
          throw new Error(`try action "${args.action}" is not supported`);
      }
    } else {
      const prev = this.lastSnapshots.get(target.id);
      const resolvedRef = prev && args.ref ? (resolveShortRef(prev, args.ref)?.ref ?? args.ref) : (args.ref ?? "");
      result = await driver.perform(target.id, resolvedRef, buildActionRequest(args));
    }

    return {
      ok: result.ok,
      targetId: target.id,
      action: args.action,
      journaled: false,
      ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
      ...(result.ok && result.value !== undefined
        ? { value: typeof result.value === "string" ? this.mask(result.value) : result.value }
        : {}),
      ...(!result.ok ? { error: { ...result.error, message: this.mask(result.error.message) } } : {}),
    };
  }

  /**
   * A thin proxy around the kernel whose `getDriver` wraps web and desktop drivers with this session's default-deny
   * allow-list (Threat Model T2), so a flow run through it can only open allowed URLs and launch allowed apps.
   */
  allowListedKernel(): OttieKernel {
    const { allowList, kernel } = this;
    const wrappedDrivers = new WeakMap<DriverProvider, DriverProvider>();
    const wrapDriver = (driver: DriverProvider | undefined): DriverProvider | undefined => {
      if (!driver) return undefined;
      const cached = wrappedDrivers.get(driver);
      if (cached) return cached;
      const proxied = new Proxy(driver, {
        get(target, prop, receiver) {
          if (prop === "openPage" && isWebCapable(target)) {
            return async (url?: string): Promise<TargetDescriptor> => {
              if (url && url !== "about:blank") allowList.assertUrlAllowed(url);
              return target.openPage(url);
            };
          }
          if (prop === "navigate" && isWebCapable(target) && target.navigate) {
            const nav = target.navigate.bind(target);
            return async (targetId: string, url: string): Promise<void> => {
              allowList.assertUrlAllowed(url);
              return nav(targetId, url);
            };
          }
          if (prop === "launchApp" && isDesktopCapable(target)) {
            return async (app: string, opts?: Record<string, unknown>): Promise<TargetDescriptor> => {
              const appName = typeof opts?.["appName"] === "string" ? opts["appName"] : undefined;
              allowList.assertAppAllowed(app, appName);
              return target.launchApp(app, opts);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      wrappedDrivers.set(driver, proxied);
      return proxied;
    };

    return new Proxy(kernel, {
      get(target, prop, receiver) {
        if (prop === "getDriver") return (id: string) => wrapDriver(target.getDriver(id));
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /** Closes every web page and desktop app this session opened (best effort). Safe to call twice. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    const webDriver = this.kernel.getDriver(this.webDriverId);
    if (isWebCapable(webDriver)) {
      for (const targetId of [...this.openedWebTargets]) {
        this.openedWebTargets.delete(targetId);
        try {
          await webDriver.closePage(targetId);
        } catch {
          // Best-effort cleanup.
        }
      }
    }

    const desktopDriver = this.kernel.getDriver(this.desktopDriverId);
    if (isDesktopCapable(desktopDriver)) {
      for (const targetId of [...this.openedDesktopTargets]) {
        this.openedDesktopTargets.delete(targetId);
        try {
          await desktopDriver.closeApp(targetId, { force: true });
        } catch {
          // Best-effort cleanup.
        }
      }
    }

    this.lastSnapshots.clear();
    this.targetDrivers.clear();
  }
}
