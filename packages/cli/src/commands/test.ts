// SPDX-License-Identifier: Apache-2.0
// `taskwright test` (PH1-T16, CAP-27): run flows in CI against recorded snapshots (JSON or trace bundles)
// or execute flow test suites against fixture apps, so automations are tested like code.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, defineService } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SecretStoreProvider,
  SnapshotResult,
  TargetDescriptor,
  UiNode,
} from "@taskwright/protocol";
import { createRuntime, journalExecutorPlugin, newRunId } from "@taskwright/sdk";
import type { Json, Workflow, z } from "@taskwright/sdk";
import { createEnvSecretsPlugin } from "@taskwright/secrets-env";
import { readTraceBundle } from "@taskwright/trace";
import { loadWorkflowModule } from "../config.js";

export interface RecordedScreen {
  readonly snapshotId?: string;
  readonly url?: string;
  readonly appName?: string;
  readonly root: UiNode;
}

export interface RecordedAction {
  readonly targetId: string;
  readonly ref: string;
  readonly kind: ActionRequest["kind"];
}

export interface SnapshotReplayDriver extends DriverProvider {
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate(targetId: string, url: string): Promise<void>;
  launchApp(app: string, opts?: Record<string, unknown>): Promise<TargetDescriptor>;
  closeApp(targetId: string): Promise<void>;
  readonly recordedActions: readonly RecordedAction[];
}

interface MutableUiNode {
  ref: string;
  role: UiNode["role"];
  name?: string;
  value?: string;
  automationId?: string;
  bounds?: UiNode["bounds"];
  states: {
    enabled: boolean;
    visible: boolean;
    focused: boolean;
    checked?: boolean | undefined;
  };
  hasChildren: boolean;
  children?: MutableUiNode[];
  nativeAttrs?: Record<string, unknown>;
}

function isSecretRef(value: unknown): value is { $secret: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$secret" in value &&
    typeof (value as { $secret?: unknown }).$secret === "string"
  );
}

function ensureRefs(raw: Record<string, unknown>, path = "0"): UiNode {
  const rawChildren = Array.isArray(raw["children"]) ? (raw["children"] as Record<string, unknown>[]) : undefined;
  const children = rawChildren?.map((child, idx) => ensureRefs(child, `${path}.${idx}`));
  const statesRaw = (raw["states"] ?? {}) as Record<string, unknown>;
  const ref = typeof raw["ref"] === "string" && raw["ref"].length > 0 ? raw["ref"] : `@snap:${path}`;
  return {
    ref,
    role: (typeof raw["role"] === "string" ? raw["role"] : "custom") as UiNode["role"],
    ...(typeof raw["name"] === "string" ? { name: raw["name"] } : {}),
    ...(typeof raw["value"] === "string" ? { value: raw["value"] } : {}),
    ...(typeof raw["automationId"] === "string" ? { automationId: raw["automationId"] } : {}),
    ...(raw["bounds"] && typeof raw["bounds"] === "object" ? { bounds: raw["bounds"] as UiNode["bounds"] } : {}),
    states: {
      enabled: typeof statesRaw["enabled"] === "boolean" ? statesRaw["enabled"] : true,
      visible: typeof statesRaw["visible"] === "boolean" ? statesRaw["visible"] : true,
      focused: typeof statesRaw["focused"] === "boolean" ? statesRaw["focused"] : false,
      ...(typeof statesRaw["checked"] === "boolean" ? { checked: statesRaw["checked"] } : {}),
    },
    hasChildren: typeof raw["hasChildren"] === "boolean" ? raw["hasChildren"] : (children?.length ?? 0) > 0,
    ...(children && children.length > 0 ? { children } : {}),
    ...(raw["nativeAttrs"] && typeof raw["nativeAttrs"] === "object"
      ? { nativeAttrs: raw["nativeAttrs"] as Record<string, unknown> }
      : {}),
  };
}

function toRecordedScreen(raw: unknown, index: number): RecordedScreen {
  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid recorded snapshot at index ${index}: expected an object`);
  }
  const obj = raw as Record<string, unknown>;
  if (obj["root"] && typeof obj["root"] === "object") {
    return {
      ...(typeof obj["snapshotId"] === "string" ? { snapshotId: obj["snapshotId"] } : {}),
      ...(typeof obj["url"] === "string" ? { url: obj["url"] } : {}),
      ...(typeof obj["appName"] === "string" ? { appName: obj["appName"] } : {}),
      root: ensureRefs(obj["root"] as Record<string, unknown>),
    };
  }
  if (typeof obj["role"] === "string") {
    return {
      snapshotId: `recorded-${index + 1}`,
      root: ensureRefs(obj),
    };
  }
  throw new Error(`Invalid recorded snapshot at index ${index}: expected { root } or a UiNode with "role"`);
}

/**
 * Loads one or more recorded screens from a JSON snapshot file (`UiNode`, `SnapshotResult`,
 * `{ screens: [...] }`, or `UiNode[]`) or a Taskwright trace bundle directory (`manifest.json` + `screens/*.json`).
 */
export function loadRecordedSnapshots(snapshotPath: string): RecordedScreen[] {
  if (!existsSync(snapshotPath)) {
    throw new Error(`Recorded snapshot path not found: ${snapshotPath}`);
  }

  const stat = statSync(snapshotPath);
  if (stat.isDirectory()) {
    const bundle = readTraceBundle(snapshotPath);
    if (!bundle) {
      throw new Error(`Directory "${snapshotPath}" is not a valid Taskwright trace bundle (missing manifest.json)`);
    }
    const screenPaths: string[] = [];
    const lastAttempt = bundle.manifest.attempts.at(-1);
    for (const step of lastAttempt?.steps ?? []) {
      for (const capture of step.captures) {
        if (capture.tree) screenPaths.push(join(bundle.dir, capture.tree));
      }
    }
    if (screenPaths.length === 0) {
      const screensDir = join(bundle.dir, "screens");
      if (existsSync(screensDir)) {
        for (const file of readdirSync(screensDir)
          .filter((name) => name.endsWith(".json"))
          .sort()) {
          screenPaths.push(join(screensDir, file));
        }
      }
    }
    if (screenPaths.length === 0) {
      throw new Error(`Trace bundle "${snapshotPath}" contains no recorded tree snapshots`);
    }
    return screenPaths.map((filePath, idx) => {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      return toRecordedScreen(parsed, idx);
    });
  }

  const parsed = JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown;
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) throw new Error(`Recorded snapshot file "${snapshotPath}" has an empty screens array`);
    return parsed.map((entry, idx) => toRecordedScreen(entry, idx));
  }
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>)["screens"])) {
    const screens = (parsed as { screens: unknown[] }).screens;
    if (screens.length === 0) throw new Error(`Recorded snapshot file "${snapshotPath}" has an empty screens array`);
    return screens.map((entry, idx) => toRecordedScreen(entry, idx));
  }
  return [toRecordedScreen(parsed, 0)];
}

function cloneTree(node: UiNode): MutableUiNode {
  return {
    ref: node.ref,
    role: node.role,
    ...(node.name !== undefined ? { name: node.name } : {}),
    ...(node.value !== undefined ? { value: node.value } : {}),
    ...(node.automationId !== undefined ? { automationId: node.automationId } : {}),
    ...(node.bounds !== undefined ? { bounds: { ...node.bounds } } : {}),
    states: { ...node.states },
    hasChildren: node.hasChildren,
    ...(node.children ? { children: node.children.map(cloneTree) } : {}),
    ...(node.nativeAttrs ? { nativeAttrs: { ...node.nativeAttrs } } : {}),
  };
}

function findNodeByRef(root: MutableUiNode, ref: string): MutableUiNode | undefined {
  if (root.ref === ref) return root;
  if (!root.children) return undefined;
  for (const child of root.children) {
    const found = findNodeByRef(child, ref);
    if (found) return found;
  }
  return undefined;
}

/**
 * In-memory replay `DriverProvider` that executes flows deterministically against recorded `UiNode` snapshots
 * with zero browser or OS application launches.
 */
export function createSnapshotReplayDriver(
  screens: readonly RecordedScreen[],
  opts: { readonly secretResolver?: SecretStoreProvider } = {},
): SnapshotReplayDriver {
  if (screens.length === 0) {
    throw new Error("createSnapshotReplayDriver requires at least one recorded screen");
  }

  interface TargetState {
    readonly descriptor: TargetDescriptor;
    readonly trees: MutableUiNode[];
    screenIndex: number;
    readonly sensitiveRefs: Set<string>;
  }

  const targets = new Map<string, TargetState>();
  const recordedActions: RecordedAction[] = [];
  let counter = 0;

  function createTarget(descriptor: TargetDescriptor): TargetDescriptor {
    targets.set(descriptor.id, {
      descriptor,
      trees: screens.map((s) => cloneTree(s.root)),
      screenIndex: 0,
      sensitiveRefs: new Set(),
    });
    return descriptor;
  }

  return {
    id: "snapshot-replay",
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: false,
    },
    recordedActions,

    canHandle: () => 100,

    async listTargets(): Promise<TargetDescriptor[]> {
      return [...targets.values()].map((t) => t.descriptor);
    },

    async openPage(url = "https://snapshot.local"): Promise<TargetDescriptor> {
      const id = `replay-web-${++counter}`;
      return createTarget({ id, kind: "web", url });
    },

    async closePage(targetId: string): Promise<void> {
      targets.delete(targetId);
    },

    async navigate(targetId: string, url: string): Promise<void> {
      const entry = targets.get(targetId);
      if (!entry) throw new Error(`Target "${targetId}" not found`);
      const matchIdx = screens.findIndex((s) => s.url === url);
      if (matchIdx >= 0) {
        entry.screenIndex = matchIdx;
      }
    },

    async launchApp(app: string, launchOpts?: Record<string, unknown>): Promise<TargetDescriptor> {
      const id = `replay-desktop-${++counter}`;
      const appName = typeof launchOpts?.["appName"] === "string" ? launchOpts["appName"] : app;
      return createTarget({ id, kind: "desktop", appName, os: "linux" });
    },

    async closeApp(targetId: string): Promise<void> {
      targets.delete(targetId);
    },

    async snapshot(targetId: string): Promise<SnapshotResult> {
      const entry = targets.get(targetId);
      if (!entry) {
        throw new Error(`Target "${targetId}" not found`);
      }
      const tree = entry.trees[entry.screenIndex];
      if (!tree) {
        throw new Error(`No recorded screen at index ${entry.screenIndex} for target "${targetId}"`);
      }
      const meta = screens[entry.screenIndex];
      return {
        snapshotId: meta?.snapshotId ?? `replay-snap-${entry.screenIndex + 1}`,
        root: cloneTree(tree) as UiNode,
      };
    },

    async perform(targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
      const started = performance.now();
      const entry = targets.get(targetId);
      if (!entry) {
        return {
          ok: false,
          error: { code: "TARGET_NOT_FOUND", message: `Target "${targetId}" not found`, retryable: false },
          durationMs: 0,
        };
      }
      const tree = entry.trees[entry.screenIndex];
      const node = tree ? findNodeByRef(tree, ref) : undefined;
      if (!node) {
        return {
          ok: false,
          error: { code: "STALE_REF", message: `Ref "${ref}" not found in recorded snapshot`, retryable: true },
          durationMs: Number((performance.now() - started).toFixed(2)),
        };
      }

      recordedActions.push({ targetId, ref, kind: action.kind });

      switch (action.kind) {
        case "fill": {
          if (isSecretRef(action.value)) {
            if (!opts.secretResolver) {
              return {
                ok: false,
                error: {
                  code: "SECRET_RESOLUTION_FAILED",
                  message: `No secretResolver configured for "${action.value.$secret}"`,
                  retryable: false,
                },
                durationMs: Number((performance.now() - started).toFixed(2)),
              };
            }
            await opts.secretResolver.resolve(action.value.$secret);
            entry.sensitiveRefs.add(ref);
            node.value = "[REDACTED]";
          } else {
            node.value = action.value;
          }
          return { ok: true, durationMs: Number((performance.now() - started).toFixed(2)) };
        }
        case "type": {
          if (isSecretRef(action.text)) {
            if (!opts.secretResolver) {
              return {
                ok: false,
                error: {
                  code: "SECRET_RESOLUTION_FAILED",
                  message: `No secretResolver configured for "${action.text.$secret}"`,
                  retryable: false,
                },
                durationMs: Number((performance.now() - started).toFixed(2)),
              };
            }
            await opts.secretResolver.resolve(action.text.$secret);
            entry.sensitiveRefs.add(ref);
            node.value = "[REDACTED]";
          } else {
            node.value = `${node.value ?? ""}${action.text}`;
          }
          return { ok: true, durationMs: Number((performance.now() - started).toFixed(2)) };
        }
        case "check": {
          node.states.checked = action.checked;
          return { ok: true, durationMs: Number((performance.now() - started).toFixed(2)) };
        }
        case "select": {
          node.value = action.value;
          return { ok: true, durationMs: Number((performance.now() - started).toFixed(2)) };
        }
        case "click": {
          if (entry.screenIndex + 1 < entry.trees.length) {
            entry.screenIndex += 1;
          }
          return { ok: true, durationMs: Number((performance.now() - started).toFixed(2)) };
        }
        case "read": {
          const prop = action.property ?? "value";
          if (entry.sensitiveRefs.has(ref) && (prop === "value" || prop === "text")) {
            return { ok: true, value: "[REDACTED]", durationMs: Number((performance.now() - started).toFixed(2)) };
          }
          if (prop === "checked") {
            return {
              ok: true,
              value: Boolean(node.states.checked),
              durationMs: Number((performance.now() - started).toFixed(2)),
            };
          }
          if (prop === "name") {
            return { ok: true, value: node.name ?? "", durationMs: Number((performance.now() - started).toFixed(2)) };
          }
          return {
            ok: true,
            value: node.value ?? node.name ?? "",
            durationMs: Number((performance.now() - started).toFixed(2)),
          };
        }
        case "focus":
        case "hover":
        case "press":
        case "scroll":
          return { ok: true, durationMs: Number((performance.now() - started).toFixed(2)) };
        default:
          return {
            ok: false,
            error: {
              code: "UNSUPPORTED_ACTION",
              message: `Action "${action.kind}" is not supported in snapshot replay`,
              retryable: false,
            },
            durationMs: Number((performance.now() - started).toFixed(2)),
          };
      }
    },
  };
}

export interface SnapshotTestOptions {
  readonly cwd: string;
  readonly flowFile?: string;
  readonly flow?: Workflow<z.ZodType, Json>;
  readonly snapshotPath: string;
  readonly input?: unknown;
  readonly inputFile?: string;
  readonly exportName?: string;
  readonly expectedResult?: unknown;
  readonly secrets?: Readonly<Record<string, string>>;
}

export interface SnapshotTestResult {
  readonly ok: boolean;
  readonly flowId: string;
  readonly runId: string;
  readonly status: string;
  readonly result?: Json;
  readonly error?: string;
  readonly modelCalls: number;
  readonly actionCount: number;
  readonly durationMs: number;
}

/**
 * Runs a single flow against recorded snapshots in an isolated temporary journal with zero browser/app launches.
 */
export async function runFlowSnapshotTest(options: SnapshotTestOptions): Promise<SnapshotTestResult> {
  const started = performance.now();
  const flow =
    options.flow ??
    (options.flowFile
      ? await loadWorkflowModule(options.cwd, options.flowFile, options.exportName)
      : (() => {
          throw new Error("runFlowSnapshotTest requires either flow or flowFile");
        })());
  const screens = loadRecordedSnapshots(resolve(options.cwd, options.snapshotPath));

  let input: unknown = options.input ?? {};
  if (options.inputFile) {
    input = JSON.parse(readFileSync(resolve(options.cwd, options.inputFile), "utf8")) as unknown;
  }

  const tempDir = mkdtempSync(join(tmpdir(), "tw-test-"));
  const dbPath = join(tempDir, "journal.db");
  const kernel = new TaskwrightKernel();
  const runId = newRunId();

  try {
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    if (options.secrets) {
      const secretsMap = options.secrets;
      await kernel.registerPlugin(
        definePlugin({
          id: "test-secrets",
          provides: {
            services: [
              defineService("secrets", "1.0.0", {
                resolve: async (name: string) => {
                  const val = secretsMap[name];
                  if (val === undefined) throw new Error(`Secret "${name}" not found`);
                  return val;
                },
              }),
            ],
          },
        }),
      );
    } else {
      await kernel.registerPlugin(createEnvSecretsPlugin());
    }

    const secretResolver = kernel.createDriverSecretResolver();
    const replayDriver = createSnapshotReplayDriver(screens, { secretResolver });
    await kernel.registerPlugin(
      definePlugin({
        id: "snapshot-replay",
        provides: { driver: replayDriver },
      }),
    );

    const runtime = createRuntime({
      kernel,
      project: "taskwright-test",
      environment: "test",
      webDriver: replayDriver.id,
      desktopDriver: replayDriver.id,
    });

    const outcome = await runtime.run(flow, input, { runId });
    const summary = await runtime.eventSummary(runId);
    const durationMs = Number((performance.now() - started).toFixed(2));
    const mask = (text: string) => kernel.masker.maskString(text);

    if (outcome.status !== "completed") {
      const rawErr =
        outcome.status === "failed"
          ? outcome.error
          : `Flow paused at step "${outcome.step}": ${outcome.reason ?? "paused"}`;
      return {
        ok: false,
        flowId: flow.id,
        runId,
        status: outcome.status,
        error: mask(rawErr),
        modelCalls: summary.model_calls,
        actionCount: replayDriver.recordedActions.length,
        durationMs,
      };
    }

    const safeResult = JSON.parse(mask(JSON.stringify(outcome.result))) as Json;
    if (options.expectedResult !== undefined && !isDeepStrictEqual(safeResult, options.expectedResult)) {
      return {
        ok: false,
        flowId: flow.id,
        runId,
        status: outcome.status,
        result: safeResult,
        error: `Result mismatch: expected ${JSON.stringify(options.expectedResult)}, got ${JSON.stringify(safeResult)}`,
        modelCalls: summary.model_calls,
        actionCount: replayDriver.recordedActions.length,
        durationMs,
      };
    }

    return {
      ok: true,
      flowId: flow.id,
      runId,
      status: outcome.status,
      result: safeResult,
      modelCalls: summary.model_calls,
      actionCount: replayDriver.recordedActions.length,
      durationMs,
    };
  } finally {
    await kernel.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export interface SuiteTestResult {
  readonly ok: boolean;
  readonly target: string;
  readonly output: string;
  readonly durationMs: number;
}

function findNearestPackageRoot(startPath: string): string {
  let cur = statSync(startPath).isDirectory() ? startPath : dirname(startPath);
  while (true) {
    if (existsSync(join(cur, "package.json"))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return startPath;
    cur = parent;
  }
}

function findVitestBin(startDir: string): string | undefined {
  let cur = startDir;
  while (true) {
    const candidate = join(cur, "node_modules", ".bin", process.platform === "win32" ? "vitest.cmd" : "vitest");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(cur);
    if (parent === cur) return undefined;
    cur = parent;
  }
}

/**
 * Runs Vitest flow test files (such as `examples/reference/<id>/ts/flow.test.ts` against fixture apps)
 * from the nearest package root using the installed local Vitest binary.
 */
export function runVitestTarget(cwd: string, targets: readonly string[]): SuiteTestResult {
  const started = performance.now();
  const absTargets = (targets.length > 0 ? targets : [cwd]).map((t) => resolve(cwd, t));
  const firstTarget = absTargets[0] ?? cwd;
  if (!existsSync(firstTarget)) {
    return {
      ok: false,
      target: targets.join(" ") || cwd,
      output: `Test target not found: ${firstTarget}`,
      durationMs: 0,
    };
  }

  const pkgRoot = findNearestPackageRoot(firstTarget);
  const vitestBin = findVitestBin(pkgRoot) ?? findVitestBin(cwd);
  if (!vitestBin) {
    return {
      ok: false,
      target: targets.join(" ") || cwd,
      output: "Could not find vitest in node_modules/.bin",
      durationMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  const relTargets = absTargets.map((t) => relative(pkgRoot, t) || ".");
  try {
    const stdout = execFileSync(vitestBin, ["run", ...relTargets], {
      cwd: pkgRoot,
      encoding: "utf8",
      stdio: "pipe",
      timeout: 600_000,
    });
    return {
      ok: true,
      target: relTargets.join(" "),
      output: stdout,
      durationMs: Number((performance.now() - started).toFixed(2)),
    };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      target: relTargets.join(" "),
      output: `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || e.message || "vitest failed",
      durationMs: Number((performance.now() - started).toFixed(2)),
    };
  }
}
