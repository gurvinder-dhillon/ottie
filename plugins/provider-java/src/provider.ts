// SPDX-License-Identifier: Apache-2.0
// The Java Swing/AWT driver (PH2-T11, ADR-006 §12): launches a Java app with the Ottie agent and drives it through
// the agent, never through OS input. Secrets are resolved only at the moment of typing (threat model T1) and
// travel to the agent over the authenticated loopback connection (T9); fields that received one are masked in
// screenshots on request.

import { performance } from "node:perf_hooks";
import { editPng } from "@ottie-ai/imaging";
import type {
  ActionErrorCode,
  ActionRequest,
  ActionResult,
  DriverCapabilities,
  DriverProvider,
  Rect,
  ScreenshotOptions,
  SecretStoreProvider,
  SnapshotOptions,
  SnapshotResult,
  TargetDescriptor,
  TextOrSecret,
  UiNode,
} from "@ottie-ai/protocol";
import { AgentCallError, launchWithAgent } from "./agent.js";
import type { AgentHello, AgentSession, JavaLaunchSpec } from "./agent.js";
import { findByRef, normaliseTree } from "./normalise.js";
import type { AgentNode, AgentWindow } from "./normalise.js";

export const JAVA_DRIVER_ID = "provider-java";

export interface JavaProviderOptions {
  /** Resolves `{ $secret }` values at the moment of typing (threat model T1). */
  readonly secretResolver?: SecretStoreProvider;
  /** Default Java runtime for jar and class path launches (default: `JAVA_HOME`, else `java` on the `PATH`). */
  readonly javaHome?: string;
  /** The agent jar (default: the one shipped in this package). */
  readonly agentJar?: string;
  /** Timeout for one agent call (default 20 s). */
  readonly callTimeoutMs?: number;
}

/** Options for `launchApp`, beyond the app itself. */
export interface JavaLaunchOptions extends Omit<JavaLaunchSpec, "app" | "agentJar"> {
  /** Target id (default `java-<n>`). */
  readonly id?: string;
}

export interface JavaProvider extends DriverProvider {
  /** Starts a Java app with the agent: a `.jar`, a native launcher, or `mainClass` with `classPath`. */
  launchApp(app: string, options?: JavaLaunchOptions): Promise<TargetDescriptor>;
  /** Ends an app this driver launched (idempotent). */
  closeApp(targetId: string, options?: { force?: boolean }): Promise<void>;
  /** Process ids of the apps this driver launched and that are still running (for leak checks). */
  pids(): number[];
}

interface LaunchedApp {
  readonly target: TargetDescriptor;
  readonly session: AgentSession;
  /** Refs of fields a secret was typed into, masked in screenshots on request. */
  readonly sensitive: Set<string>;
  /** The latest canonical tree, to know an element's role before acting on it. */
  last?: UiNode | undefined;
}

const REF = /^[0-9]+(\/[0-9]+)*(#[0-9a-f]+)?$/;

function fail(code: ActionErrorCode, message: string, start: number, retryable = false): ActionResult {
  return { ok: false, error: { code, message, retryable }, durationMs: performance.now() - start };
}

function fromAgent(error: unknown, start: number): ActionResult {
  if (error instanceof AgentCallError) {
    switch (error.code) {
      case "STALE_REF":
      case "NO_WINDOW":
      case "BAD_REQUEST":
        return fail("STALE_REF", error.message, start, true);
      case "NOT_EDITABLE":
      case "NO_ACTION":
      case "NOT_SELECTABLE":
      case "NO_OPTION":
        return fail("ELEMENT_NOT_ACTIONABLE", error.message, start);
      case "TIMEOUT":
        return fail("TIMEOUT", error.message, start, true);
      default:
        return fail("INTERNAL_ERROR", error.message, start);
    }
  }
  return fail("INTERNAL_ERROR", error instanceof Error ? error.message : String(error), start);
}

export function createJavaProvider(options: JavaProviderOptions = {}): JavaProvider {
  const apps = new Map<string, LaunchedApp>();
  let counter = 0;
  let disposed = false;
  let snapshotCounter = 0;
  const timeout = options.callTimeoutMs ?? 20_000;

  const capabilities: DriverCapabilities = {
    backgroundActions: true,
    skeletonDrill: false,
    nativeQueryPushdown: false,
    screenshots: true,
    redactedScreenshots: true,
    coordinateActions: false,
  };

  async function resolveText(value: TextOrSecret): Promise<{ text: string; secret: boolean }> {
    if (typeof value === "string") return { text: value, secret: false };
    if (!options.secretResolver) throw new Error(`No secret store is configured to resolve "${value.$secret}"`);
    return { text: await options.secretResolver.resolve(value.$secret), secret: true };
  }

  /** The window a snapshot or screenshot is about: an open modal dialog, else the focused window, else the first. */
  async function activeWindow(app: LaunchedApp, surface?: string): Promise<AgentWindow> {
    const windows = await app.session.call<AgentWindow[]>("windows", {}, timeout);
    if (windows.length === 0) throw new AgentCallError("NO_WINDOW", "the app has no visible window");
    const modal = [...windows].reverse().find((w) => w.modal);
    if (modal) return modal;
    if (surface && surface !== "window") {
      const dialog = [...windows].reverse().find((w) => /Dialog/.test(w.className ?? ""));
      if (dialog) return dialog;
    }
    return windows.find((w) => w.focused) ?? (windows[0] as AgentWindow);
  }

  async function tree(app: LaunchedApp, opts: SnapshotOptions = {}): Promise<UiNode> {
    const window = await activeWindow(app, opts.surface);
    const raw = await app.session.call<AgentNode>("snapshot", { window: window.id }, timeout);
    const root = normaliseTree(raw, opts.maxDepth === undefined ? {} : { maxDepth: opts.maxDepth });
    app.last = root;
    return root;
  }

  async function nodeFor(app: LaunchedApp, ref: string): Promise<UiNode | undefined> {
    const cached = app.last && findByRef(app.last, ref);
    if (cached) return cached;
    return findByRef(await tree(app), ref);
  }

  const provider: JavaProvider = {
    id: JAVA_DRIVER_ID,
    capabilities,

    canHandle(target) {
      if (apps.has(target.id)) return 100;
      return target.nativeAttrs?.["toolkit"] === "java" ? 90 : 0;
    },

    async listTargets() {
      return [...apps.values()].filter((a) => a.session.alive()).map((a) => a.target);
    },

    async launchApp(app, launch = {}) {
      if (disposed) throw new Error("Cannot launchApp() after the driver has been disposed");
      const { id: wanted, ...spec } = launch;
      const session = await launchWithAgent({
        ...spec,
        app,
        ...((spec.javaHome ?? options.javaHome) ? { javaHome: spec.javaHome ?? options.javaHome } : {}),
        ...(options.agentJar ? { agentJar: options.agentJar } : {}),
      });
      const id = wanted ?? `java-${++counter}`;
      const hello: AgentHello = session.hello;
      let title: string | undefined;
      try {
        const windows = await waitForWindows(session, launch.timeoutMs ?? 30_000);
        title = windows[0]?.title ?? undefined;
      } catch (error) {
        await session.close(true);
        throw error;
      }
      const target: TargetDescriptor = {
        id,
        kind: "desktop",
        appName: app,
        ...(title ? { title } : {}),
        ...(session.pid !== undefined ? { pid: session.pid } : {}),
        os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
        nativeAttrs: {
          toolkit: "java",
          driver: JAVA_DRIVER_ID,
          agent: hello.agent,
          protocol: hello.protocol,
          javaVersion: hello.java.version,
          javaVendor: hello.java.vendor,
          javaArch: hello.java.arch,
        },
      };
      apps.set(id, { target, session, sensitive: new Set() });
      return target;
    },

    async closeApp(targetId, closeOptions = {}) {
      const app = apps.get(targetId);
      if (!app) return;
      apps.delete(targetId);
      await app.session.close(closeOptions.force ?? true);
    },

    pids() {
      return [...apps.values()]
        .filter((a) => a.session.alive() && a.session.pid !== undefined)
        .map((a) => a.session.pid as number);
    },

    async snapshot(targetId, opts = {}): Promise<SnapshotResult> {
      const app = apps.get(targetId);
      if (!app) throw new Error(`TARGET_NOT_FOUND: no Java app with target id "${targetId}"`);
      let root = await tree(app, opts);
      if (opts.rootRef) {
        const sub = findByRef(root, opts.rootRef);
        if (!sub) throw new Error(`STALE_REF: ${opts.rootRef} is not in the current tree`);
        root = sub;
      }
      return { snapshotId: `${targetId}:${++snapshotCounter}`, root };
    },

    async perform(targetId, ref, action: ActionRequest): Promise<ActionResult> {
      const start = performance.now();
      const app = apps.get(targetId);
      if (!app) return fail("TARGET_NOT_FOUND", `no Java app with target id "${targetId}"`, start);
      if (!REF.test(ref)) return fail("STALE_REF", `"${ref}" is not a ref from this driver`, start, true);
      const call = <T>(method: string, params: Record<string, unknown>) =>
        app.session.call<T>(method, { ref, ...params }, timeout);
      try {
        switch (action.kind) {
          case "click": {
            const node = await nodeFor(app, ref);
            const role = node?.role;
            if (role === "treeitem" && (action.clickCount ?? 1) >= 2 && node?.nativeAttrs?.["expanded"] === false) {
              await call("expand", {});
            } else if (role === "cell" || role === "treeitem" || role === "tab") {
              await call("select", {});
            } else {
              await call("click", {});
            }
            break;
          }
          case "fill": {
            const { text, secret } = await resolveText(action.value).catch((e: Error) => {
              throw Object.assign(e, { secretFailure: true });
            });
            await call("fill", { text });
            if (secret) app.sensitive.add(ref);
            break;
          }
          case "type": {
            const { text, secret } = await resolveText(action.text).catch((e: Error) => {
              throw Object.assign(e, { secretFailure: true });
            });
            const current = await call<{ value?: string | null; masked?: boolean }>("read", {});
            if (current.masked && !secret) {
              return fail(
                "ELEMENT_NOT_ACTIONABLE",
                "typing appends, and a password field's text cannot be read: use fill",
                start,
              );
            }
            await call("fill", { text: current.masked ? text : `${current.value ?? ""}${text}` });
            if (secret) app.sensitive.add(ref);
            break;
          }
          case "select":
            await call("choose", { option: action.value });
            break;
          case "check": {
            const node = await call<AgentNode>("read", {});
            const checked = (node.states ?? []).includes("checked");
            if (checked !== action.checked) await call("click", {});
            break;
          }
          case "read": {
            const raw = await call<AgentNode>("read", {});
            const property = action.property ?? "text";
            const value =
              property === "checked"
                ? (raw.states ?? []).includes("checked")
                : property === "name"
                  ? (raw.name ?? "")
                  : property === "value"
                    ? raw.masked
                      ? null
                      : (raw.value ?? null)
                    : raw.masked
                      ? ""
                      : (raw.value ?? raw.name ?? "");
            return { ok: true, value, durationMs: performance.now() - start };
          }
          case "scroll":
            break; // the agent reaches elements without scrolling them into view
          case "custom": {
            if (action.name === "expand") await call("expand", {});
            else if (action.name === "selectItem") await call("select", {});
            else if (action.name === "choose") await call("choose", { option: String(action.args?.["option"] ?? "") });
            else return fail("UNSUPPORTED_ACTION", `unknown custom action "${action.name}"`, start);
            break;
          }
          default:
            return fail(
              "UNSUPPORTED_ACTION",
              `"${action.kind}" is not supported by the Java driver (it acts through Swing, not OS input)`,
              start,
            );
        }
        app.last = undefined; // the tree may have changed
        return { ok: true, durationMs: performance.now() - start };
      } catch (error) {
        if ((error as { secretFailure?: boolean }).secretFailure) {
          return fail("SECRET_RESOLUTION_FAILED", (error as Error).message, start);
        }
        return fromAgent(error, start);
      }
    },

    async captureScreenshot(targetId, region?: Rect, shotOptions: ScreenshotOptions = {}) {
      const app = apps.get(targetId);
      if (!app) throw new Error(`TARGET_NOT_FOUND: no Java app with target id "${targetId}"`);
      const window = await activeWindow(app);
      const { png } = await app.session.call<{ png: string }>("screenshot", { window: window.id }, timeout);
      const image = new Uint8Array(Buffer.from(png, "base64"));
      const mask: Rect[] = [...(shotOptions.mask ?? [])];
      if (shotOptions.redactSensitive && app.sensitive.size > 0) {
        const root = await tree(app);
        for (const ref of app.sensitive) {
          const b = findByRef(root, ref)?.bounds;
          if (b) mask.push(b);
        }
      }
      return editPng(image, { ...(region ? { crop: region } : {}), mask });
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      const all = [...apps.values()];
      apps.clear();
      await Promise.all(all.map((a) => a.session.close(true)));
    },
  };
  return provider;
}

async function waitForWindows(session: AgentSession, timeoutMs: number): Promise<AgentWindow[]> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const windows = await session.call<AgentWindow[]>("windows", {}, timeoutMs);
    if (windows.length > 0) return windows;
    if (Date.now() > end) throw new Error(`the Java app showed no window within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
