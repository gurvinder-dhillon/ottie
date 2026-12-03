import type { Readable, Writable } from "node:stream";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { generateRunId, loadWorkflowModule } from "@taskwright/cli";
import type { TaskwrightKernel } from "@taskwright/core";
import { createLocator } from "@taskwright/locators";
import { z } from "@taskwright/protocol";
import type { ActionRequest, DriverProvider, TargetDescriptor, UiNode } from "@taskwright/protocol";
import { createRuntime } from "@taskwright/sdk";
import { TargetAllowList, TargetNotAllowedError } from "./allowlist.js";
import type { TargetAllowListOptions } from "./allowlist.js";
import { formatCompactSnapshot, resolveShortRef } from "./snapshot.js";
import type { CompactSnapshot } from "./snapshot.js";

export interface AuthoringMcpOptions extends TargetAllowListOptions {
  /** Kernel with drivers and executor loaded. */
  readonly kernel: TaskwrightKernel;
  /** Working directory used to resolve relative flow file paths in `run`. */
  readonly cwd?: string;
  /** Web driver id (default: `"playwright"`). */
  readonly webDriverId?: string;
  /** Desktop driver id (default: `"provider-agent-desktop"`). */
  readonly desktopDriverId?: string;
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

const SecretOrStringSchema = z.union([z.string(), z.object({ $secret: z.string().min(1) }).strict()]);

const SNAPSHOT_INPUT_SHAPE = {
  targetId: z.string().min(1).optional().describe("Existing allow-listed target ID."),
  url: z.string().min(1).optional().describe("Allow-listed URL to open (or navigate to when targetId is given)."),
  app: z.string().min(1).optional().describe("Allow-listed desktop app name or bundle ID to launch (--no-attach)."),
  appName: z.string().min(1).optional().describe("Optional display app name when launching by bundle ID."),
  skeleton: z.boolean().optional().describe("Return shallow skeleton outline with drill counts."),
  rootRef: z.string().min(1).optional().describe("Short ref (e.g. e3) or provider ref to drill into."),
  maxDepth: z.number().int().nonnegative().optional(),
  maxNodes: z.number().int().positive().optional(),
};

const TRY_STEP_INPUT_SHAPE = {
  targetId: z.string().min(1),
  action: z.enum(["click", "fill", "type", "press", "select", "check", "hover", "focus", "read"]),
  ref: z.string().min(1).optional().describe("Short ref from the latest snapshot (e.g. e4) or provider ref."),
  selector: z
    .string()
    .min(1)
    .optional()
    .describe("Taskwright selector (e.g. id=invoice-number or role=button[name='Post'])."),
  value: SecretOrStringSchema.optional(),
  key: z.string().min(1).optional(),
  checked: z.boolean().optional(),
  property: z.enum(["text", "value", "name", "checked"]).optional(),
  timeoutMs: z.number().int().positive().optional(),
};

const RUN_INPUT_SHAPE = {
  flowFile: z.string().min(1).describe("Path to the workflow module (relative to server cwd or absolute)."),
  input: z.record(z.string(), z.unknown()).optional().describe("JSON input object for the workflow."),
  runId: z.string().min(1).optional().describe("Optional explicit run ID (pass an existing ID to resume)."),
  exportName: z.string().min(1).optional().describe("Optional named workflow export."),
};

const SnapshotArgsSchema = z.object(SNAPSHOT_INPUT_SHAPE);
const TryStepArgsSchema = z.object(TRY_STEP_INPUT_SHAPE);
const RunArgsSchema = z.object(RUN_INPUT_SHAPE);

export interface AuthoringMcpServer {
  /** The underlying official `@modelcontextprotocol/sdk` `McpServer`. */
  readonly mcp: McpServer;
  /** Session target allow-list (Threat Model T2). */
  readonly allowList: TargetAllowList;
  /** Connects the MCP server to any official SDK `Transport` (stdio, in-memory, etc.). */
  connect(transport: Transport): Promise<void>;
  /** Closes the MCP server and every web/desktop target opened during the session. */
  dispose(): Promise<void>;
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

function buildActionRequest(parsed: z.infer<typeof TryStepArgsSchema>): ActionRequest {
  switch (parsed.action) {
    case "click":
      return { kind: "click" };
    case "fill":
      if (parsed.value === undefined) throw new Error('try_step action "fill" requires "value"');
      return { kind: "fill", value: parsed.value };
    case "type":
      if (parsed.value === undefined) throw new Error('try_step action "type" requires "value"');
      return { kind: "type", text: parsed.value };
    case "press":
      if (!parsed.key) throw new Error('try_step action "press" requires "key"');
      return { kind: "press", key: parsed.key };
    case "select":
      if (typeof parsed.value !== "string") throw new Error('try_step action "select" requires string "value"');
      return { kind: "select", value: parsed.value };
    case "check":
      return { kind: "check", checked: parsed.checked ?? true };
    case "hover":
      return { kind: "hover" };
    case "focus":
      return { kind: "focus" };
    case "read":
      return { kind: "read", ...(parsed.property ? { property: parsed.property } : {}) };
  }
}

/**
 * Creates the Taskwright authoring MCP server backed by the official
 * `@modelcontextprotocol/sdk` `McpServer`, exposing `snapshot`, `try_step`, and `run`.
 */
export function createAuthoringMcpServer(options: AuthoringMcpOptions): AuthoringMcpServer {
  const { kernel } = options;
  const cwd = options.cwd ?? process.cwd();
  const webDriverId = options.webDriverId ?? "playwright";
  const desktopDriverId = options.desktopDriverId ?? "provider-agent-desktop";
  const allowList = new TargetAllowList(options);

  const lastSnapshots = new Map<string, CompactSnapshot>();
  const targetDrivers = new Map<string, DriverProvider>();
  const openedWebTargets = new Set<string>();
  const openedDesktopTargets = new Set<string>();
  const mask = (text: string) => kernel.masker.maskString(text);

  const mcp = new McpServer({
    name: "@taskwright/mcp",
    version: "0.0.0",
  });

  function formatToolError(err: unknown): CallToolResult {
    const message = mask(err instanceof Error ? err.message : String(err));
    return {
      isError: true,
      content: [{ type: "text", text: message }],
      structuredContent: {
        error: message,
        ...(err instanceof TargetNotAllowedError ? { code: "TARGET_NOT_ALLOWED" } : {}),
      },
    };
  }

  async function findDriverAndTarget(targetId: string): Promise<{ driver: DriverProvider; target: TargetDescriptor }> {
    const cachedDriver = targetDrivers.get(targetId);
    if (cachedDriver) {
      const targets = await cachedDriver.listTargets();
      const target = targets.find((t) => t.id === targetId);
      if (target) {
        return { driver: cachedDriver, target };
      }
    }

    for (const id of [webDriverId, desktopDriverId]) {
      const driver = kernel.getDriver(id);
      if (!driver) continue;
      const targets = await driver.listTargets();
      const target = targets.find((t) => t.id === targetId);
      if (target) {
        targetDrivers.set(targetId, driver);
        return { driver, target };
      }
    }

    throw new Error(`Target "${targetId}" not found on any loaded driver`);
  }

  async function handleSnapshot(args: z.infer<typeof SnapshotArgsSchema>): Promise<CallToolResult> {
    let driver: DriverProvider;
    let target: TargetDescriptor;

    if (args.url) {
      allowList.assertUrlAllowed(args.url);
      const webDriver = kernel.getDriver(webDriverId);
      if (!isWebCapable(webDriver)) {
        throw new Error(`Web driver "${webDriverId}" with openPage() is not loaded in the kernel`);
      }

      if (args.targetId) {
        const found = await findDriverAndTarget(args.targetId);
        allowList.assertTargetAllowed(found.target);
        if (webDriver.navigate) {
          await webDriver.navigate(args.targetId, args.url);
        }
        driver = found.driver;
        target = { ...found.target, url: args.url };
      } else {
        target = await webDriver.openPage(args.url);
        openedWebTargets.add(target.id);
        targetDrivers.set(target.id, webDriver);
        allowList.allowTargetId(target.id);
        driver = webDriver;
      }
    } else if (args.app) {
      allowList.assertAppAllowed(args.app, args.appName);
      const desktopDriver = kernel.getDriver(desktopDriverId);
      if (!isDesktopCapable(desktopDriver)) {
        throw new Error(`Desktop driver "${desktopDriverId}" with launchApp() is not loaded in the kernel`);
      }
      target = await desktopDriver.launchApp(args.app, {
        ...(args.appName ? { appName: args.appName } : {}),
        forceCloseOnDispose: true,
      });
      openedDesktopTargets.add(target.id);
      targetDrivers.set(target.id, desktopDriver);
      allowList.allowTargetId(target.id);
      driver = desktopDriver;
    } else if (args.targetId) {
      const found = await findDriverAndTarget(args.targetId);
      allowList.assertTargetAllowed(found.target);
      driver = found.driver;
      target = found.target;
    } else {
      throw new Error('snapshot requires "url", "app", or "targetId"');
    }

    let providerRootRef: string | undefined;
    let drillRefToSubtree: string | undefined;
    if (args.rootRef) {
      const prev = lastSnapshots.get(target.id);
      const prevNode = prev ? resolveShortRef(prev, args.rootRef) : undefined;
      if (prevNode) {
        drillRefToSubtree = prevNode.ref;
        const nativeRef = prevNode.nativeAttrs?.["nativeRef"];
        if (typeof nativeRef === "string" && nativeRef.length > 0) {
          providerRootRef = prevNode.ref;
        }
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
        ? {
            snapshotId: rawSnap.snapshotId,
            root: findUiNodeByRef(rawSnap.root, drillRefToSubtree) ?? rawSnap.root,
          }
        : rawSnap;

    const compact = formatCompactSnapshot(effectiveSnap, {
      targetId: target.id,
      surface: target.kind,
      ...(args.skeleton !== undefined ? { skeleton: args.skeleton } : {}),
      ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
      ...(args.maxNodes !== undefined ? { maxNodes: args.maxNodes } : {}),
    });
    lastSnapshots.set(target.id, compact);

    const safeText = mask(compact.text);
    return {
      content: [{ type: "text", text: safeText }],
      structuredContent: {
        targetId: target.id,
        snapshotId: compact.snapshotId,
        stats: compact.stats,
        snapshot: safeText,
      },
    };
  }

  async function handleTryStep(args: z.infer<typeof TryStepArgsSchema>): Promise<CallToolResult> {
    if (!args.ref && !args.selector) {
      throw new Error('try_step requires either "ref" or "selector"');
    }

    // Threat Model T2: verify target is allow-listed before acting.
    // Note: try_step NEVER touches the SQLite journal (no run, no steps, no journal writes).
    const { driver, target } = await findDriverAndTarget(args.targetId);
    allowList.assertTargetAllowed(target);

    let result;
    if (args.selector) {
      const locator = createLocator(driver, target.id, args.selector, {
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      });
      switch (args.action) {
        case "click":
          result = await locator.click();
          break;
        case "fill":
          if (args.value === undefined) throw new Error('try_step action "fill" requires "value"');
          result = await locator.fill(args.value);
          break;
        case "type":
          if (args.value === undefined) throw new Error('try_step action "type" requires "value"');
          result = await locator.type(args.value);
          break;
        case "press":
          if (!args.key) throw new Error('try_step action "press" requires "key"');
          result = await locator.press(args.key);
          break;
        case "select":
          if (typeof args.value !== "string") throw new Error('try_step action "select" requires string "value"');
          result = await locator.select(args.value);
          break;
        case "check":
          result = await locator.check(args.checked ?? true);
          break;
        case "hover":
          result = await locator.hover();
          break;
        case "focus":
          result = await locator.focus();
          break;
        case "read":
          result = await locator.read(args.property ?? "text");
          break;
      }
    } else {
      const prev = lastSnapshots.get(target.id);
      const resolvedRef = prev && args.ref ? (resolveShortRef(prev, args.ref)?.ref ?? args.ref) : (args.ref ?? "");
      const request = buildActionRequest(args);
      result = await driver.perform(target.id, resolvedRef, request);
    }

    const safePayload: Record<string, unknown> = {
      ok: result.ok,
      targetId: target.id,
      action: args.action,
      journaled: false,
      ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
      ...(result.ok && result.value !== undefined
        ? { value: typeof result.value === "string" ? mask(result.value) : result.value }
        : {}),
      ...(!result.ok
        ? {
            error: {
              ...result.error,
              message: mask(result.error.message),
            },
          }
        : {}),
    };

    return {
      content: [{ type: "text", text: JSON.stringify(safePayload) }],
      structuredContent: safePayload,
      ...(!result.ok ? { isError: true } : {}),
    };
  }

  async function handleRun(args: z.infer<typeof RunArgsSchema>): Promise<CallToolResult> {
    const flow = await loadWorkflowModule(cwd, args.flowFile, args.exportName);
    const runId = args.runId ?? generateRunId();

    const runtime = createRuntime({
      kernel,
      webDriver: webDriverId,
      desktopDriver: desktopDriverId,
    });
    const outcome = await runtime.run(flow, args.input ?? {}, { runId });
    const [summary, events] = await Promise.all([runtime.eventSummary(runId), runtime.events(runId)]);

    const payload: Record<string, unknown> = {
      runId,
      flowId: flow.id,
      outcome,
      summary,
      events,
    };
    const safeJson = mask(JSON.stringify(payload));
    return {
      content: [{ type: "text", text: safeJson }],
      structuredContent: JSON.parse(safeJson) as Record<string, unknown>,
      ...(outcome.status === "failed" ? { isError: true } : {}),
    };
  }

  mcp.registerTool(
    "snapshot",
    {
      description:
        "Capture a compact, untrusted-data-framed accessibility snapshot with short refs (e1, e2, ...) for an allow-listed target, URL, or desktop app.",
      inputSchema: SNAPSHOT_INPUT_SHAPE,
    },
    async (args) => {
      try {
        return await handleSnapshot(SnapshotArgsSchema.parse(args));
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  mcp.registerTool(
    "try_step",
    {
      description:
        "Test a single UI action (click, fill, type, press, select, check, hover, focus, read) on an allow-listed target by short ref or selector. Does NOT journal.",
      inputSchema: TRY_STEP_INPUT_SHAPE,
    },
    async (args) => {
      try {
        return await handleTryStep(TryStepArgsSchema.parse(args));
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  mcp.registerTool(
    "run",
    {
      description:
        "Run a Taskwright workflow file through the durable runtime and return its outcome, summary (including model_calls), and events.",
      inputSchema: RUN_INPUT_SHAPE,
    },
    async (args) => {
      try {
        return await handleRun(RunArgsSchema.parse(args));
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  let disposed = false;

  return {
    mcp,
    allowList,

    async connect(transport: Transport): Promise<void> {
      await mcp.connect(transport);
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;

      try {
        await mcp.close();
      } catch {
        // Best-effort close if never connected or already closed.
      }

      const webDriver = kernel.getDriver(webDriverId);
      if (isWebCapable(webDriver)) {
        for (const targetId of [...openedWebTargets]) {
          openedWebTargets.delete(targetId);
          try {
            await webDriver.closePage(targetId);
          } catch {
            // Best-effort cleanup.
          }
        }
      }

      const desktopDriver = kernel.getDriver(desktopDriverId);
      if (isDesktopCapable(desktopDriver)) {
        for (const targetId of [...openedDesktopTargets]) {
          openedDesktopTargets.delete(targetId);
          try {
            await desktopDriver.closeApp(targetId, { force: true });
          } catch {
            // Best-effort cleanup.
          }
        }
      }

      lastSnapshots.clear();
      targetDrivers.clear();
    },
  };
}

/**
 * Serves an `AuthoringMcpServer` over stdio using the official SDK's `StdioServerTransport`
 * (Threat Model T2: stdio only by default, no listening port).
 */
export async function serveAuthoringMcp(
  server: AuthoringMcpServer,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<void> {
  const transport = new StdioServerTransport(input, output);
  const closed = new Promise<void>((resolve) => {
    const prev = transport.onclose;
    transport.onclose = () => {
      prev?.();
      resolve();
    };
    input.once("end", resolve);
    input.once("close", resolve);
  });

  try {
    await server.connect(transport);
    await closed;
  } finally {
    await server.dispose();
  }
}
