import type { Readable, Writable } from "node:stream";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  AuthoringSession,
  READ_PROPERTIES,
  TRY_ACTIONS,
  TargetNotAllowedError,
  diagnoseRun,
  generateRunId,
  loadWorkflowModule,
  runInput,
  traceDirFor,
} from "ottie";
import type { OttieKernel } from "@ottie-ai/core";
import { getExecutor } from "@ottie-ai/journal";
import { z } from "@ottie-ai/protocol";
import { createRuntime } from "@ottie-ai/sdk";
import type { TargetAllowList, TargetAllowListOptions } from "./allowlist.js";

export interface AuthoringMcpOptions extends TargetAllowListOptions {
  /** Kernel with drivers and executor loaded. */
  readonly kernel: OttieKernel;
  /** Working directory used to resolve relative flow file paths in `run`, `diagnose_run`, and `retry_run`. */
  readonly cwd?: string;
  /** SQLite journal path used by `diagnose_run` and `retry_run` (default: resolved from `cwd` / `ottie.config.json`). */
  readonly dbPath?: string;
  /** Web driver id (default: `"playwright"`). */
  readonly webDriverId?: string;
  /** Desktop driver id (default: `"provider-agent-desktop"`). */
  readonly desktopDriverId?: string;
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
  action: z.enum(TRY_ACTIONS),
  ref: z.string().min(1).optional().describe("Short ref from the latest snapshot (e.g. e4) or provider ref."),
  selector: z
    .string()
    .min(1)
    .optional()
    .describe("Ottie selector (e.g. id=invoice-number or role=button[name='Post'])."),
  value: SecretOrStringSchema.optional(),
  key: z.string().min(1).optional(),
  checked: z.boolean().optional(),
  property: z.enum(READ_PROPERTIES).optional(),
  timeoutMs: z.number().int().positive().optional(),
};

const RUN_INPUT_SHAPE = {
  flowFile: z.string().min(1).describe("Path to the workflow module (relative to server cwd or absolute)."),
  input: z.record(z.string(), z.unknown()).optional().describe("JSON input object for the workflow."),
  runId: z.string().min(1).optional().describe("Optional explicit run ID (pass an existing ID to resume)."),
  exportName: z.string().min(1).optional().describe("Optional named workflow export."),
};

const DIAGNOSE_RUN_INPUT_SHAPE = {
  run_id: z.string().min(1).describe("The failed run ID to diagnose."),
  flow: z
    .string()
    .min(1)
    .optional()
    .describe("Optional path to the flow file (relative to server cwd or absolute) to load its selector lockfile."),
};

const RETRY_RUN_INPUT_SHAPE = {
  run_id: z.string().min(1).describe("The failed run ID to re-run with its original journaled input."),
  flow: z.string().min(1).describe("Path to the patched flow file (relative to server cwd or absolute)."),
  exportName: z.string().min(1).optional().describe("Optional named workflow export."),
};

const SnapshotArgsSchema = z.object(SNAPSHOT_INPUT_SHAPE);
const TryStepArgsSchema = z.object(TRY_STEP_INPUT_SHAPE);
const RunArgsSchema = z.object(RUN_INPUT_SHAPE);
const DiagnoseRunArgsSchema = z.object(DIAGNOSE_RUN_INPUT_SHAPE);
const RetryRunArgsSchema = z.object(RETRY_RUN_INPUT_SHAPE);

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

/**
 * Creates the Ottie authoring MCP server backed by the official
 * `@modelcontextprotocol/sdk` `McpServer`, exposing `snapshot`, `try_step`, and `run`.
 */
export function createAuthoringMcpServer(options: AuthoringMcpOptions): AuthoringMcpServer {
  const { kernel } = options;
  const cwd = options.cwd ?? process.cwd();
  const dbPath = options.dbPath;
  const webDriverId = options.webDriverId ?? "playwright";
  const desktopDriverId = options.desktopDriverId ?? "provider-agent-desktop";
  // snapshot and try_step are thin wrappers around the session `ottie snapshot` and `ottie try` use too (#225).
  const session = new AuthoringSession({ ...options, kernel, webDriverId, desktopDriverId });
  const allowList = session.allowList;
  const mask = (text: string) => session.mask(text);

  const mcp = new McpServer({
    name: "@ottie-ai/mcp",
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

  async function handleSnapshot(args: z.infer<typeof SnapshotArgsSchema>): Promise<CallToolResult> {
    const out = await session.snapshot(args);
    return {
      content: [{ type: "text", text: out.snapshot }],
      structuredContent: {
        targetId: out.targetId,
        snapshotId: out.snapshotId,
        stats: out.stats,
        snapshot: out.snapshot,
      },
    };
  }

  async function handleTryStep(args: z.infer<typeof TryStepArgsSchema>): Promise<CallToolResult> {
    // try_step NEVER touches the SQLite journal (no run, no steps, no journal writes).
    const payload = await session.tryStep(args);
    return {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: { ...payload },
      ...(!payload.ok ? { isError: true } : {}),
    };
  }

  /** The kernel, held to the session allow-list (Threat Model T2), for `run` and `retry_run`. */
  const allowListedKernel = (): OttieKernel => session.allowListedKernel();

  async function handleRun(args: z.infer<typeof RunArgsSchema>): Promise<CallToolResult> {
    const flow = await loadWorkflowModule(cwd, args.flowFile, args.exportName);
    const runId = args.runId ?? generateRunId();

    const runtime = createRuntime({
      kernel: allowListedKernel(), // `run` is held to the session allow-list too (Threat Model T2)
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

  async function handleDiagnoseRun(args: z.infer<typeof DiagnoseRunArgsSchema>): Promise<CallToolResult> {
    const diagnosis = diagnoseRun({
      cwd,
      runId: args.run_id,
      ...(args.flow ? { flowFile: args.flow } : {}),
      ...(dbPath ? { dbPath } : {}),
    });
    const safeJson = mask(JSON.stringify(diagnosis));
    return {
      content: [{ type: "text", text: safeJson }],
      structuredContent: JSON.parse(safeJson) as Record<string, unknown>,
    };
  }

  async function handleRetryRun(args: z.infer<typeof RetryRunArgsSchema>): Promise<CallToolResult> {
    const existing = await getExecutor(kernel.services).getRun(args.run_id);
    const originalInput = runInput(cwd, args.run_id, dbPath);
    const flow = await loadWorkflowModule(cwd, args.flow, args.exportName);
    const runtime = createRuntime({
      kernel: allowListedKernel(),
      ...(existing?.identity?.project ? { project: existing.identity.project } : {}),
      ...(existing?.identity?.environment ? { environment: existing.identity.environment } : {}),
      webDriver: webDriverId,
      desktopDriver: desktopDriverId,
      trace: { dir: traceDirFor(cwd, dbPath) },
    });
    const outcome = await runtime.run(flow, originalInput, { runId: args.run_id });
    const [summary, events] = await Promise.all([runtime.eventSummary(args.run_id), runtime.events(args.run_id)]);

    const payload: Record<string, unknown> = {
      runId: args.run_id,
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
        "Test a single UI action (click, fill, type, press, select, check, hover, focus, read) on an allow-listed target by short ref or selector. Does NOT journal, but it really acts: never use it to click a control that submits, saves, sends, pays or deletes. Check that such a control exists with `read` or `hover`, write the step into the flow, and let `run` perform it once, journaled, after the user has agreed that the target may be changed.",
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
        "Run an Ottie workflow file through the durable runtime, under the server's default-deny target allow-list (only allowed URLs and apps), and return its outcome, summary (including model_calls), and events.",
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

  mcp.registerTool(
    "diagnose_run",
    {
      description:
        "Diagnose a failed Ottie run (same output as `ottie fix --json`): failed step and action, flow file:line:column, failing screen from the trace, ranked candidate selectors, skipped heals, and hints. Applying heals to the lockfile stays a human-reviewed CLI step (`ottie fix --apply-heals`, ADR-005 §7) and is not exposed by this server.",
      inputSchema: DIAGNOSE_RUN_INPUT_SHAPE,
    },
    async (args) => {
      try {
        return await handleDiagnoseRun(DiagnoseRunArgsSchema.parse(args));
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  mcp.registerTool(
    "retry_run",
    {
      description:
        "Re-run a failed Ottie run with the same run ID and its original journaled input after patching the flow, enforced under the server's default-deny target allow-list (only allowed URLs and apps). Completed steps replay from the journal. Applying heals to the lockfile stays a human-reviewed CLI step (`ottie fix --apply-heals`, ADR-005 §7).",
      inputSchema: RETRY_RUN_INPUT_SHAPE,
    },
    async (args) => {
      try {
        return await handleRetryRun(RetryRunArgsSchema.parse(args));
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

      await session.dispose();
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
