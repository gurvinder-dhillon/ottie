import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type {
  ActionErrorCode,
  ActionRequest,
  ActionResult,
  CoordinateAction,
  DriverProvider,
  DriverWaitForOptions,
  KeyModifier,
  ParsedSelector,
  Rect,
  ScreenshotOptions,
  SecretStoreProvider,
  SnapshotOptions,
  SnapshotResult,
  TargetDescriptor,
  TargetOs,
  UiNode,
} from "@taskwright/protocol";
import { createAgentDesktopCliRunner } from "./cli.js";
import type { AgentDesktopRunner } from "./cli.js";
import { editPng, pngSize } from "@taskwright/imaging";
import {
  formatAgentDesktopError,
  isSecretRef,
  normaliseBounds,
  normaliseDesktopTree,
  redactActionForEvent,
  scoreDesktopTarget,
  stripBidiMarks,
} from "./normalise.js";
import type { NormaliseContext, RawDesktopNode, RefRegistryEntry } from "./normalise.js";
import {
  buildFindArgs,
  canPushDownSelector,
  isPureTextSelector,
  nodeMatchesHasText,
  normaliseFindMatches,
} from "./pushdown.js";
import type { FindData, WaitData } from "./pushdown.js";

export interface AgentDesktopDriverEvent {
  readonly timestamp: string;
  readonly targetId: string;
  readonly ref: string;
  readonly action: Record<string, unknown>;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly errorCode?: ActionErrorCode;
}

export interface AgentDesktopProviderOptions {
  /** Custom CLI runner (used for dependency injection in tests). */
  readonly runner?: AgentDesktopRunner;
  /** Path to the `agent-desktop` binary (defaults to the bundled binary). */
  readonly binaryPath?: string;
  /** Optional `agent-desktop` session namespace. */
  readonly session?: string;
  /** Opt in to physical pointer/keyboard delivery (`--headed`). Default: false (headless AX). */
  readonly headed?: boolean;
  /** Default CLI command timeout in ms (default: 30_000). */
  readonly defaultTimeoutMs?: number;
  /** Secret store for blind injection of `SecretRef` values (Threat Model T1). */
  readonly secretResolver?: SecretStoreProvider;
  /** Optional observer receiving redacted action events. */
  readonly onEvent?: (event: AgentDesktopDriverEvent) => void;
}

export interface LaunchAppOptions {
  /** Command-line arguments forwarded to the launched app (`--arg=...`). */
  readonly args?: readonly string[];
  /** Environment variables for the launched process (`--env KEY=VALUE`). */
  readonly env?: Readonly<Record<string, string>>;
  /** Working directory for the launched process. */
  readonly cwd?: string;
  /** Bring the app forward and wait for a window (default: false to stay backgrounded). */
  readonly activate?: boolean;
  /** Launch timeout in ms (default: 30_000). */
  readonly timeoutMs?: number;
  /** Optional explicit target ID. */
  readonly id?: string;
  /** Optional app name override used for subsequent `snapshot --app` / `close-app` calls. */
  readonly appName?: string;
  /** Use `--force` when closing this app during `dispose()` (e.g. unsaved temp documents). */
  readonly forceCloseOnDispose?: boolean;
}

export interface DesktopPermissionState {
  readonly accessibility: string;
  readonly screenRecording: string;
  readonly automation: string;
}

export interface AgentDesktopDriverProvider extends DriverProvider {
  launchApp(app: string, opts?: LaunchAppOptions): Promise<TargetDescriptor>;
  closeApp(targetId: string, opts?: { force?: boolean }): Promise<void>;
  attachTarget(target: TargetDescriptor, meta?: { windowId?: string }): TargetDescriptor;
  invalidateTarget(targetId: string): void;
  getTrackedPids(): number[];
  getPermissions(): Promise<DesktopPermissionState>;
  readonly events: readonly AgentDesktopDriverEvent[];
}

interface TargetEntry {
  readonly id: string;
  readonly appIdentifier: string;
  readonly appName: string;
  windowId?: string;
  pid?: number;
  title?: string;
  readonly ownedByProvider: boolean;
  readonly forceCloseOnDispose: boolean;
  generation: number;
  queryNodeCounter: number;
  refMap: Map<string, RefRegistryEntry>;
  readonly sensitiveNativeRefs: Set<string>;
}

interface LaunchData {
  readonly app?: string;
  readonly pid?: number;
  readonly window?: {
    readonly id?: string | number;
    readonly title?: string;
  };
}

interface SnapshotData {
  readonly snapshot_id?: string;
  readonly tree?: RawDesktopNode;
}

interface ScreenshotData {
  readonly base64?: string;
  readonly image_base64?: string;
  readonly png_base64?: string;
  readonly data?: string;
}

interface StatusData {
  readonly permissions?: {
    readonly accessibility?: { readonly state?: string };
    readonly screen_recording?: { readonly state?: string };
    readonly automation?: { readonly state?: string };
  };
}

function currentTargetOs(): TargetOs {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

/** The focused element that has an actionable ref, if any. */
function findFocused(root: UiNode): UiNode | undefined {
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.states.focused && node.ref) return node;
    for (const child of node.children ?? []) stack.push(child);
  }
  return undefined;
}

function fail(
  code: ActionErrorCode,
  message: string,
  durationMs: number,
  retryable = code === "STALE_REF",
): ActionResult {
  return {
    ok: false,
    error: { code, message, retryable },
    durationMs,
  };
}

function formatKeyCombo(key: string, modifiers?: readonly KeyModifier[]): string {
  if (!modifiers || modifiers.length === 0) {
    return key;
  }
  const mapped = modifiers.map((mod) => {
    switch (mod) {
      case "meta":
        return "cmd";
      case "control":
        return "ctrl";
      default:
        return mod;
    }
  });
  return [...mapped, key].join("+");
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidExit(pid: number, timeoutMs = 1_500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return !isPidAlive(pid);
}

/**
 * Creates the default desktop `DriverProvider` backed by `vercel-labs/agent-desktop`.
 */
export function createAgentDesktopProvider(opts: AgentDesktopProviderOptions = {}): AgentDesktopDriverProvider {
  const runner =
    opts.runner ??
    createAgentDesktopCliRunner({
      ...(opts.binaryPath !== undefined ? { binaryPath: opts.binaryPath } : {}),
      ...(opts.session !== undefined ? { session: opts.session } : {}),
      ...(opts.headed !== undefined ? { headed: opts.headed } : {}),
      ...(opts.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: opts.defaultTimeoutMs } : {}),
    });

  const targets = new Map<string, TargetEntry>();
  const events: AgentDesktopDriverEvent[] = [];
  let targetCounter = 0;
  let disposed = false;

  function toDescriptor(entry: TargetEntry): TargetDescriptor {
    return {
      id: entry.id,
      kind: "desktop",
      appName: entry.appName,
      os: currentTargetOs(),
      ...(entry.title !== undefined ? { title: entry.title } : {}),
      ...(entry.pid !== undefined ? { pid: entry.pid } : {}),
      ...(entry.windowId !== undefined ? { nativeAttrs: { windowId: entry.windowId } } : {}),
    };
  }

  function emitEvent(ev: AgentDesktopDriverEvent): void {
    events.push(ev);
    opts.onEvent?.(ev);
  }

  function scopeArgs(entry: TargetEntry): string[] {
    if (entry.windowId) {
      return ["--window-id", entry.windowId];
    }
    return ["--app", entry.appName];
  }

  async function resolveTextOrSecret(value: string | { $secret: string }): Promise<string> {
    if (!isSecretRef(value)) {
      return value;
    }
    if (!opts.secretResolver) {
      throw new Error(`No secretResolver configured to resolve secret "${value.$secret}"`);
    }
    return opts.secretResolver.resolve(value.$secret);
  }

  async function closeEntry(entry: TargetEntry, force: boolean): Promise<void> {
    const closeTarget = entry.appName || entry.appIdentifier;
    const args = ["close-app", closeTarget];
    if (force) {
      args.push("--force");
    }

    const res = await runner.exec(args, { allowFail: true, timeoutMs: 10_000 });
    if (!res.ok && !force) {
      await runner.exec(["close-app", closeTarget, "--force"], { allowFail: true, timeoutMs: 10_000 });
    }

    if (entry.pid !== undefined && isPidAlive(entry.pid)) {
      const exited = await waitForPidExit(entry.pid, 1_500);
      if (!exited) {
        try {
          process.kill(entry.pid, "SIGTERM");
        } catch {
          // Already exited.
        }
        const exitedAfterTerm = await waitForPidExit(entry.pid, 1_000);
        if (!exitedAfterTerm) {
          try {
            process.kill(entry.pid, "SIGKILL");
          } catch {
            // Already exited.
          }
          await waitForPidExit(entry.pid, 500);
        }
      }
    }
  }

  /** The window's PNG, as agent-desktop captures it (pixels, not points). */
  async function windowScreenshot(entry: TargetEntry): Promise<Uint8Array> {
    const res = await runner.exec<ScreenshotData>(["screenshot", ...scopeArgs(entry)], { allowFail: true });
    if (res.ok) {
      const b64 = res.data?.base64 ?? res.data?.image_base64 ?? res.data?.png_base64 ?? res.data?.data;
      if (typeof b64 === "string" && b64.length > 0) {
        return Uint8Array.from(Buffer.from(b64, "base64"));
      }
    }

    // Fallback: write to a temporary file and always delete it in `finally`.
    const tmpPath = join(tmpdir(), `tw-desktop-shot-${randomUUID()}.png`);
    try {
      await runner.exec(["screenshot", ...scopeArgs(entry), tmpPath]);
      return new Uint8Array(readFileSync(tmpPath));
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }

  /**
   * The window's frame on screen, in points, read from a one-level snapshot through the runner directly: unlike
   * `provider.snapshot`, it leaves the refs a flow holds valid.
   */
  async function windowFrame(entry: TargetEntry): Promise<Rect> {
    const res = await runner.exec<SnapshotData>([
      "snapshot",
      ...scopeArgs(entry),
      "--include-bounds",
      "--max-depth",
      "0",
    ]);
    const frame = normaliseBounds(res.data?.tree?.bounds);
    if (!frame || frame.w <= 0 || frame.h <= 0) throw new Error(`the window of "${entry.appName}" has no frame`);
    return frame;
  }

  const provider: AgentDesktopDriverProvider = {
    id: "provider-agent-desktop",
    capabilities: {
      backgroundActions: true,
      skeletonDrill: true,
      nativeQueryPushdown: true,
      screenshots: true,
      // Clicking at a point needs physical input on the desktop: only declared when the user opted in (PH1-T07).
      coordinateActions: opts.headed === true,
    },

    events,

    canHandle(target: TargetDescriptor): number {
      return scoreDesktopTarget(target);
    },

    async listTargets(): Promise<TargetDescriptor[]> {
      return [...targets.values()].map(toDescriptor);
    },

    async launchApp(app: string, launchOpts: LaunchAppOptions = {}): Promise<TargetDescriptor> {
      if (disposed) {
        throw new Error("Cannot launchApp() after provider has been disposed");
      }

      // Safety rule (AGENTS.md §7): always pass --no-attach so we never hijack a user's open app.
      const args: string[] = ["launch", app, "--no-attach"];
      if (launchOpts.activate) {
        args.push("--activate");
      }
      if (launchOpts.timeoutMs !== undefined) {
        args.push("--timeout", String(launchOpts.timeoutMs));
      }
      if (launchOpts.cwd) {
        args.push("--cwd", launchOpts.cwd);
      }
      if (launchOpts.env) {
        for (const [key, val] of Object.entries(launchOpts.env)) {
          args.push("--env", `${key}=${val}`);
        }
      }
      if (launchOpts.args) {
        for (const arg of launchOpts.args) {
          args.push(`--arg=${arg}`);
        }
      }

      const env = await runner.exec<LaunchData>(args, {
        timeoutMs: (launchOpts.timeoutMs ?? 30_000) + 5_000,
      });

      const id = launchOpts.id ?? `desktop-${++targetCounter}`;
      const appName = launchOpts.appName ?? env.data?.app ?? app;
      const windowId = env.data?.window?.id !== undefined ? String(env.data.window.id) : undefined;
      const pid = typeof env.data?.pid === "number" ? env.data.pid : undefined;
      const title = typeof env.data?.window?.title === "string" ? env.data.window.title : undefined;

      const entry: TargetEntry = {
        id,
        appIdentifier: app,
        appName,
        ...(windowId !== undefined ? { windowId } : {}),
        ...(pid !== undefined ? { pid } : {}),
        ...(title !== undefined ? { title } : {}),
        ownedByProvider: true,
        forceCloseOnDispose: launchOpts.forceCloseOnDispose ?? false,
        generation: 0,
        queryNodeCounter: 0,
        refMap: new Map(),
        sensitiveNativeRefs: new Set(),
      };
      targets.set(id, entry);
      return toDescriptor(entry);
    },

    attachTarget(target: TargetDescriptor, meta?: { windowId?: string }): TargetDescriptor {
      const entry: TargetEntry = {
        id: target.id,
        appIdentifier: target.appName ?? target.id,
        appName: target.appName ?? target.id,
        ...(meta?.windowId !== undefined ? { windowId: meta.windowId } : {}),
        ...(target.pid !== undefined ? { pid: target.pid } : {}),
        ...(target.title !== undefined ? { title: target.title } : {}),
        ownedByProvider: false,
        forceCloseOnDispose: false,
        generation: 0,
        queryNodeCounter: 0,
        refMap: new Map(),
        sensitiveNativeRefs: new Set(),
      };
      targets.set(target.id, entry);
      return toDescriptor(entry);
    },

    async closeApp(targetId: string, closeOpts?: { force?: boolean }): Promise<void> {
      const entry = targets.get(targetId);
      if (!entry) {
        return;
      }
      targets.delete(targetId);
      await closeEntry(entry, closeOpts?.force ?? entry.forceCloseOnDispose);
    },

    invalidateTarget(targetId: string): void {
      const entry = targets.get(targetId);
      if (!entry) {
        return;
      }
      entry.generation += 1;
      entry.queryNodeCounter = 0;
      entry.refMap.clear();
    },

    getTrackedPids(): number[] {
      const pids = new Set<number>(runner.getActiveChildPids());
      for (const entry of targets.values()) {
        if (entry.ownedByProvider && entry.pid !== undefined) {
          pids.add(entry.pid);
        }
      }
      return [...pids];
    },

    async getPermissions(): Promise<DesktopPermissionState> {
      const res = await runner.exec<StatusData>(["status"]);
      return {
        accessibility: res.data?.permissions?.accessibility?.state ?? "unknown",
        screenRecording: res.data?.permissions?.screen_recording?.state ?? "unknown",
        automation: res.data?.permissions?.automation?.state ?? "unknown",
      };
    },

    async snapshot(targetId: string, snapshotOpts?: SnapshotOptions): Promise<SnapshotResult> {
      const entry = targets.get(targetId);
      if (!entry) {
        throw new Error(`Target "${targetId}" not found`);
      }

      const isSecondarySurface = snapshotOpts?.surface !== undefined && snapshotOpts.surface !== "window";
      const scope = isSecondarySurface ? ["--app", entry.appName] : scopeArgs(entry);
      const args: string[] = ["snapshot", ...scope, "--include-bounds"];
      if (snapshotOpts?.surface) {
        args.push("--surface", snapshotOpts.surface);
      }
      if (snapshotOpts?.skeleton) {
        args.push("--skeleton");
      }
      if (snapshotOpts?.maxDepth !== undefined) {
        args.push("--max-depth", String(snapshotOpts.maxDepth));
      }
      if (snapshotOpts?.rootRef) {
        const refEntry = entry.refMap.get(snapshotOpts.rootRef);
        const nativeRoot = refEntry?.nativeRef ?? snapshotOpts.rootRef;
        args.push("--root", nativeRoot);
      }

      const res = await runner.exec<SnapshotData>(args);
      if (!res.data?.tree) {
        throw new Error(`agent-desktop snapshot returned no accessibility tree for target "${targetId}"`);
      }

      const nextRefMap = new Map<string, RefRegistryEntry>();
      const ctx: NormaliseContext = {
        generation: entry.generation,
        refMap: nextRefMap,
        nodeCounter: 0,
      };
      const root = normaliseDesktopTree(res.data.tree, ctx);

      // Carry forward sensitive-field markers for any native refs that received a SecretRef.
      for (const [ref, info] of nextRefMap.entries()) {
        if (info.nativeRef && entry.sensitiveNativeRefs.has(info.nativeRef) && !info.isSensitive) {
          nextRefMap.set(ref, { ...info, isSensitive: true });
        }
      }

      entry.refMap = nextRefMap;

      return {
        snapshotId: res.data.snapshot_id ?? `snap-${entry.id}-g${entry.generation}-${Date.now()}`,
        root,
      };
    },

    async query(targetId: string, parsedSelector: ParsedSelector): Promise<UiNode[] | undefined> {
      const entry = targets.get(targetId);
      if (!entry) {
        throw new Error(`Target "${targetId}" not found`);
      }
      if (!canPushDownSelector(parsedSelector)) {
        return undefined;
      }

      let currentNodes: UiNode[] | undefined;
      for (const segment of parsedSelector.segments) {
        const hasFilter =
          segment.role !== undefined ||
          segment.automationId !== undefined ||
          segment.name !== undefined ||
          segment.text !== undefined;

        if (!hasFilter && segment.nth !== undefined) {
          if (!currentNodes) return undefined;
          const picked = currentNodes[segment.nth];
          currentNodes = picked ? [picked] : [];
          continue;
        }

        let rootNativeRef: string | undefined;
        if (currentNodes !== undefined) {
          if (currentNodes.length === 0) return [];
          if (currentNodes.length > 1) return undefined;
          const parent = currentNodes[0];
          const parentNativeRef = parent ? entry.refMap.get(parent.ref)?.nativeRef : undefined;
          if (!parentNativeRef) return undefined;
          rootNativeRef = parentNativeRef;
        }

        const args = buildFindArgs(scopeArgs(entry), segment, rootNativeRef);
        if (!args) return undefined;

        const res = await runner.exec<FindData>(args, { allowFail: true });
        if (!res.ok) {
          if (res.error?.code === "INVALID_ARGS" || res.error?.code === "UNSUPPORTED") {
            return undefined;
          }
          throw new Error(res.error?.message ?? "agent-desktop find failed");
        }

        const normalised = normaliseFindMatches(
          res.data?.matches ?? [],
          segment,
          entry.generation,
          entry.queryNodeCounter,
          entry.sensitiveNativeRefs,
        );
        entry.queryNodeCounter = normalised.nextCounter;
        for (const [ref, info] of normalised.refEntries) {
          entry.refMap.set(ref, info);
        }
        currentNodes = normalised.nodes;
      }

      return currentNodes ?? [];
    },

    async waitFor(targetId: string, parsedSelector: ParsedSelector, waitOpts?: DriverWaitForOptions): Promise<boolean> {
      const entry = targets.get(targetId);
      if (!entry) {
        throw new Error(`Target "${targetId}" not found`);
      }
      if (!canPushDownSelector(parsedSelector)) {
        return false;
      }

      const state = waitOpts?.state ?? "visible";
      const timeoutMs = waitOpts?.timeoutMs ?? 5_000;
      const hasText = waitOpts?.hasText;

      // Native `agent-desktop wait` handles positive appearance/text predicates; hidden/detached and RegExp
      // fall back to `Locator.waitFor` polling `driver.query()` (`agent-desktop find`, still zero snapshots).
      if ((state !== "visible" && state !== "attached") || hasText instanceof RegExp) {
        return false;
      }

      const pureText = isPureTextSelector(parsedSelector);
      if (pureText !== undefined && hasText === undefined) {
        const res = await runner.exec<WaitData>(
          ["wait", "--app", entry.appName, "--text", pureText.text, "--timeout", String(timeoutMs)],
          { allowFail: true, timeoutMs: timeoutMs + 5_000 },
        );
        if (!res.ok) {
          if (res.error?.code === "TIMEOUT") {
            throw new Error(`Timeout waiting for "${parsedSelector.raw}" after ${timeoutMs}ms`);
          }
          return false;
        }
        if (!pureText.exact) return true;
        // Exact `text=...`: confirm an element's own name/value matches exactly via `find --exact`.
        const exactMatches = await provider.query?.(targetId, parsedSelector);
        if (!exactMatches) return false;
        if (exactMatches.length > 1) {
          throw new Error(`Strict mode violation: resolved to ${exactMatches.length} elements`);
        }
        const only = exactMatches[0];
        return only !== undefined && (state === "attached" || only.states.visible);
      }

      const matches = await provider.query?.(targetId, parsedSelector);
      if (matches === undefined) return false;

      if (matches.length > 1) {
        if (hasText === undefined) {
          throw new Error(`Strict mode violation: resolved to ${matches.length} elements`);
        }
        const filtered = matches.filter((n) => nodeMatchesHasText(n, hasText));
        if (filtered.length > 1) {
          throw new Error(`Strict mode violation: resolved to ${filtered.length} elements`);
        }
        const only = filtered[0];
        if (only && (state === "attached" || only.states.visible)) return true;
      }

      const single = matches.length === 1 ? matches[0] : undefined;
      if (typeof hasText === "string") {
        if (single && nodeMatchesHasText(single, hasText) && (state === "attached" || single.states.visible)) {
          return true;
        }
        const waitRes = await runner.exec<WaitData>(
          ["wait", "--app", entry.appName, "--text", hasText, "--timeout", String(timeoutMs)],
          { allowFail: true, timeoutMs: timeoutMs + 5_000 },
        );
        if (!waitRes.ok) {
          if (waitRes.error?.code === "TIMEOUT") {
            throw new Error(`Timeout waiting for "${parsedSelector.raw}" matching "${hasText}" after ${timeoutMs}ms`);
          }
          return false;
        }
        const verified = await provider.query?.(targetId, parsedSelector);
        if (!verified) return false;
        const matched = verified.filter((n) => nodeMatchesHasText(n, hasText));
        if (matched.length > 1) {
          throw new Error(`Strict mode violation: resolved to ${matched.length} elements`);
        }
        const found = matched[0];
        return found !== undefined && (state === "attached" || found.states.visible);
      }

      if (single) {
        const nativeRef = entry.refMap.get(single.ref)?.nativeRef;
        if (nativeRef) {
          const predicate = state === "attached" ? "exists" : "visible";
          const waitRes = await runner.exec<WaitData>(
            [
              "wait",
              "--app",
              entry.appName,
              "--element",
              nativeRef,
              "--predicate",
              predicate,
              "--timeout",
              String(timeoutMs),
            ],
            { allowFail: true, timeoutMs: timeoutMs + 5_000 },
          );
          if (waitRes.ok) return true;
          if (waitRes.error?.code === "TIMEOUT") {
            throw new Error(`Timeout waiting for "${parsedSelector.raw}" (${state}) after ${timeoutMs}ms`);
          }
          return false;
        }
        if (state === "attached" || single.states.visible) {
          return true;
        }
      }

      return false;
    },

    async perform(targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
      const started = performance.now();
      const safeAction = redactActionForEvent(action);

      const finish = (result: ActionResult): ActionResult => {
        emitEvent({
          timestamp: new Date().toISOString(),
          targetId,
          ref,
          action: safeAction,
          ok: result.ok,
          durationMs: result.durationMs ?? Number((performance.now() - started).toFixed(2)),
          ...(!result.ok ? { errorCode: result.error.code } : {}),
        });
        return result;
      };

      const entry = targets.get(targetId);
      if (!entry) {
        return finish(
          fail(
            "TARGET_NOT_FOUND",
            `Target "${targetId}" is not registered with provider-agent-desktop`,
            Number((performance.now() - started).toFixed(2)),
            false,
          ),
        );
      }

      const refEntry = entry.refMap.get(ref);
      if (!refEntry) {
        return finish(
          fail(
            "STALE_REF",
            `Ref "${ref}" is stale or not present in the latest snapshot for "${targetId}"`,
            Number((performance.now() - started).toFixed(2)),
            true,
          ),
        );
      }

      if (!refEntry.nativeRef) {
        return finish(
          fail(
            "ELEMENT_NOT_ACTIONABLE",
            `Ref "${ref}" (${refEntry.role}) has no interactive agent-desktop handle`,
            Number((performance.now() - started).toFixed(2)),
            false,
          ),
        );
      }

      const nativeRef = refEntry.nativeRef;

      try {
        switch (action.kind) {
          case "click": {
            let cmd = "click";
            if (action.button === "right") {
              cmd = "right-click";
            } else if (action.clickCount === 2) {
              cmd = "double-click";
            } else if (action.clickCount === 3) {
              cmd = "triple-click";
            }
            const res = await runner.exec([cmd, nativeRef], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, `${cmd} failed`);
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "fill": {
            let resolved: string;
            try {
              resolved = await resolveTextOrSecret(action.value);
            } catch (err) {
              const durationMs = Number((performance.now() - started).toFixed(2));
              return finish(
                fail(
                  "SECRET_RESOLUTION_FAILED",
                  err instanceof Error ? err.message : "Failed to resolve secret",
                  durationMs,
                  false,
                ),
              );
            }

            if (isSecretRef(action.value)) {
              entry.sensitiveNativeRefs.add(nativeRef);
              entry.refMap.set(ref, { ...refEntry, isSensitive: true });
            }

            if (action.clear) {
              await runner.exec(["clear", nativeRef], { allowFail: true });
            }

            // A secret goes on stdin, never on the command line (where other local users can see it with ps).
            const res = isSecretRef(action.value)
              ? await runner.exec(["set-value", nativeRef, "--stdin"], { allowFail: true, stdin: resolved })
              : await runner.exec(["set-value", nativeRef, resolved], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "set-value failed");
              // Never echo `resolved` in error messages (Threat Model T1).
              const safeMsg =
                isSecretRef(action.value) && resolved.length > 0
                  ? formatted.message.replaceAll(resolved, "[REDACTED]")
                  : formatted.message;
              return finish(fail(formatted.code, safeMsg, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "type": {
            let resolved: string;
            try {
              resolved = await resolveTextOrSecret(action.text);
            } catch (err) {
              const durationMs = Number((performance.now() - started).toFixed(2));
              return finish(
                fail(
                  "SECRET_RESOLUTION_FAILED",
                  err instanceof Error ? err.message : "Failed to resolve secret",
                  durationMs,
                  false,
                ),
              );
            }

            if (isSecretRef(action.text)) {
              entry.sensitiveNativeRefs.add(nativeRef);
              entry.refMap.set(ref, { ...refEntry, isSensitive: true });
            }

            const res = isSecretRef(action.text)
              ? await runner.exec(["type", nativeRef, "--stdin"], { allowFail: true, stdin: resolved })
              : await runner.exec(["type", nativeRef, resolved], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "type failed");
              const safeMsg =
                isSecretRef(action.text) && resolved.length > 0
                  ? formatted.message.replaceAll(resolved, "[REDACTED]")
                  : formatted.message;
              return finish(fail(formatted.code, safeMsg, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "read": {
            const prop = action.property ?? "value";
            const durationMsNow = () => Number((performance.now() - started).toFixed(2));

            if (refEntry.isSensitive && (prop === "value" || prop === "text")) {
              return finish({ ok: true, value: "[REDACTED]", durationMs: durationMsNow() });
            }

            if (prop === "checked") {
              const res = await runner.exec<{ result?: boolean; value?: boolean }>(["is", nativeRef, "checked"], {
                allowFail: true,
              });
              if (!res.ok) {
                const formatted = formatAgentDesktopError(res.error, "is checked failed");
                return finish(fail(formatted.code, formatted.message, durationMsNow(), formatted.retryable));
              }
              const val = res.data?.result ?? res.data?.value ?? false;
              return finish({ ok: true, value: Boolean(val), durationMs: durationMsNow() });
            }

            const cliProp = prop === "name" ? "title" : prop;
            const res = await runner.exec<{ value?: unknown; text?: unknown; title?: unknown }>(
              ["get", nativeRef, "--property", cliProp],
              { allowFail: true },
            );
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "get failed");
              return finish(fail(formatted.code, formatted.message, durationMsNow(), formatted.retryable));
            }

            const rawVal = res.data?.value ?? res.data?.text ?? res.data?.title ?? "";
            const normalised = typeof rawVal === "string" ? stripBidiMarks(rawVal) : rawVal;
            return finish({ ok: true, value: normalised, durationMs: durationMsNow() });
          }

          case "check": {
            const cmd = action.checked ? "check" : "uncheck";
            const res = await runner.exec([cmd, nativeRef], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, `${cmd} failed`);
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "select": {
            const res = await runner.exec(["select", nativeRef, action.value], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "select failed");
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "focus": {
            const res = await runner.exec(["focus", nativeRef], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "focus failed");
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "hover": {
            const res = await runner.exec(["hover", nativeRef], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "hover failed");
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "press": {
            const combo = formatKeyCombo(action.key, action.modifiers);
            const res = await runner.exec(["press", combo], { allowFail: true });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "press failed");
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "scroll": {
            const dy = action.deltaY ?? 0;
            const dx = action.deltaX ?? 0;
            let direction = "down";
            const amount = Math.max(1, Math.round(Math.abs(dy || dx || 3)));
            if (Math.abs(dy) >= Math.abs(dx)) {
              direction = dy < 0 ? "up" : "down";
            } else {
              direction = dx < 0 ? "left" : "right";
            }
            const res = await runner.exec(["scroll", nativeRef, "--direction", direction, "--amount", String(amount)], {
              allowFail: true,
            });
            const durationMs = Number((performance.now() - started).toFixed(2));
            if (!res.ok) {
              const formatted = formatAgentDesktopError(res.error, "scroll failed");
              return finish(fail(formatted.code, formatted.message, durationMs, formatted.retryable));
            }
            return finish({ ok: true, durationMs });
          }

          case "custom":
          default: {
            const durationMs = Number((performance.now() - started).toFixed(2));
            return finish(
              fail(
                "UNSUPPORTED_ACTION",
                `Action "${action.kind}" is not supported by provider-agent-desktop`,
                durationMs,
                false,
              ),
            );
          }
        }
      } catch (err) {
        const durationMs = Number((performance.now() - started).toFixed(2));
        return finish(fail("INTERNAL_ERROR", err instanceof Error ? err.message : String(err), durationMs, false));
      }
    },

    async captureScreenshot(targetId: string, region?: Rect, options?: ScreenshotOptions): Promise<Uint8Array> {
      const entry = targets.get(targetId);
      if (!entry) {
        throw new Error(`Target "${targetId}" not found`);
      }
      const png = await windowScreenshot(entry);
      if (!region && !options?.mask?.length) return png;
      // Regions and masks are in window points; the image is in pixels (2 per point on a Retina display).
      const frame = await windowFrame(entry);
      return editPng(png, {
        ...(region ? { crop: region } : {}),
        ...(options?.mask ? { mask: options.mask } : {}),
        scale: pngSize(png).width / frame.w,
      });
    },

    async performAt(targetId: string, action: CoordinateAction): Promise<ActionResult> {
      const started = performance.now();
      const ms = () => Number((performance.now() - started).toFixed(2));
      const done = (result: ActionResult): ActionResult => {
        emitEvent({
          timestamp: new Date().toISOString(),
          targetId,
          ref: `@(${action.x},${action.y})`,
          action:
            action.kind === "type"
              ? {
                  kind: "type",
                  x: action.x,
                  y: action.y,
                  text: isSecretRef(action.text) ? `[REDACTED:$secret:${action.text.$secret}]` : action.text,
                }
              : { ...action },
          ok: result.ok,
          durationMs: result.durationMs ?? ms(),
          ...(!result.ok ? { errorCode: result.error.code } : {}),
        });
        return result;
      };
      const entry = targets.get(targetId);
      if (!entry) {
        return done(
          fail("TARGET_NOT_FOUND", `Target "${targetId}" is not registered with provider-agent-desktop`, ms(), false),
        );
      }
      if (opts.headed !== true) {
        // Never escalated automatically (PH1-T41): physical input moves the real cursor and takes focus.
        return done(
          fail(
            "PERMISSION_DENIED",
            "coordinate actions on the desktop need physical input: opt in with createAgentDesktopProvider({ headed: true })",
            ms(),
            false,
          ),
        );
      }
      let frame: Rect;
      try {
        frame = await windowFrame(entry);
      } catch (error) {
        return done(fail("TARGET_NOT_FOUND", error instanceof Error ? error.message : String(error), ms(), false));
      }
      // A physical click lands wherever the screen is: only ever inside this app's own window (AGENTS.md §7).
      if (action.x > frame.w || action.y > frame.h) {
        return done(
          fail(
            "ELEMENT_NOT_ACTIONABLE",
            `(${action.x}, ${action.y}) is outside the window (${frame.w}x${frame.h})`,
            ms(),
            false,
          ),
        );
      }
      const focus = await runner.exec(["focus-window", ...scopeArgs(entry)], { allowFail: true });
      if (!focus.ok) {
        const f = formatAgentDesktopError(focus.error, "focus-window failed");
        return done(fail(f.code, f.message, ms(), f.retryable));
      }
      const xy = `--xy=${Math.round(frame.x + action.x)},${Math.round(frame.y + action.y)}`;
      const args = ["mouse-click", xy];
      if (action.kind === "click") {
        if (action.button) args.push("--button", action.button);
        if (action.clickCount) args.push("--count", String(action.clickCount));
        for (const m of action.modifiers ?? []) args.push("--modifiers", m === "control" ? "ctrl" : m);
      }
      const click = await runner.exec(args, { allowFail: true });
      if (!click.ok) {
        const f = formatAgentDesktopError(click.error, "mouse-click failed");
        return done(fail(f.code, f.message, ms(), f.retryable));
      }
      if (action.kind === "click") return done({ ok: true, durationMs: ms() });
      // Type into whatever the click focused, through the same path as a locator's type (secrets on stdin).
      const { root } = await provider.snapshot(targetId);
      const focused = findFocused(root);
      if (!focused) {
        return done(
          fail("ELEMENT_NOT_ACTIONABLE", `nothing took keyboard focus at (${action.x}, ${action.y})`, ms(), false),
        );
      }
      const typed = await provider.perform(targetId, focused.ref, { kind: "type", text: action.text });
      return done(typed.ok ? { ok: true, durationMs: ms() } : typed);
    },

    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;

      const owned = [...targets.values()].filter((t) => t.ownedByProvider);
      targets.clear();

      for (const entry of owned) {
        try {
          await closeEntry(entry, entry.forceCloseOnDispose);
        } catch {
          // Best-effort cleanup during disposal.
        }
      }

      await runner.dispose();
    },
  };

  return provider;
}
