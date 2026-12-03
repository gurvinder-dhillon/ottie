import { z } from "zod";
import { ActionRequestSchema, ActionResultSchema } from "./actions.js";
import { CanHandleScoreSchema, SnapshotOptionsSchema, SnapshotResultSchema } from "./driver.js";
import { HookNameSchema, PluginManifestSchema } from "./plugin.js";
import { ServiceMethodNameSchema, ServiceNameSchema } from "./services.js";
import { RunIdentitySchema } from "./identity.js";
import { ParsedSelectorSchema, RectSchema, TargetDescriptorSchema, UiNodeSchema } from "./ui.js";
import { SemverSchema } from "./version.js";

export const JSON_RPC_VERSION = "2.0" as const;

export const JSON_RPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  PROTOCOL_VERSION_MISMATCH: -32001,
  CAPABILITY_NOT_SUPPORTED: -32002,
} as const;

export const JsonRpcIdSchema = z.union([z.string().min(1), z.number().int()]);

export type JsonRpcId = z.infer<typeof JsonRpcIdSchema>;

export const JsonRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string().min(1),
  data: z.unknown().optional(),
});

export type JsonRpcError = z.infer<typeof JsonRpcErrorSchema>;

export const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: JsonRpcIdSchema,
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type JsonRpcRequest = z.infer<typeof JsonRpcRequestSchema>;

export const JsonRpcNotificationSchema = z.object({
  jsonrpc: z.literal(JSON_RPC_VERSION),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type JsonRpcNotification = z.infer<typeof JsonRpcNotificationSchema>;

export const JsonRpcSuccessResponseSchema = z.object({
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: JsonRpcIdSchema,
  result: z.unknown(),
});

export type JsonRpcSuccessResponse = z.infer<typeof JsonRpcSuccessResponseSchema>;

export const JsonRpcErrorResponseSchema = z.object({
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: JsonRpcIdSchema.nullable(),
  error: JsonRpcErrorSchema,
});

export type JsonRpcErrorResponse = z.infer<typeof JsonRpcErrorResponseSchema>;

export const JsonRpcResponseSchema = z.union([JsonRpcSuccessResponseSchema, JsonRpcErrorResponseSchema]);

export type JsonRpcResponse = z.infer<typeof JsonRpcResponseSchema>;

export const JsonRpcMessageSchema = z.union([
  JsonRpcRequestSchema,
  JsonRpcNotificationSchema,
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
]);

export type JsonRpcMessage = z.infer<typeof JsonRpcMessageSchema>;

// ---------------------------------------------------------------------------
// Taskwright stdio plugin JSON-RPC method contracts (ADR-003)
// ---------------------------------------------------------------------------

export const PROTOCOL_METHODS = {
  PLUGIN_HANDSHAKE: "plugin/handshake",
  PLUGIN_SHUTDOWN: "plugin/shutdown",
  DRIVER_CAN_HANDLE: "driver/canHandle",
  DRIVER_LIST_TARGETS: "driver/listTargets",
  DRIVER_SNAPSHOT: "driver/snapshot",
  DRIVER_QUERY: "driver/query",
  DRIVER_PERFORM: "driver/perform",
  DRIVER_CAPTURE_SCREENSHOT: "driver/captureScreenshot",
  HOOKS_INVOKE: "hooks/invoke",
  SECRETS_RESOLVE: "secrets/resolve",
  SERVICE_CALL: "service/call",
  JOURNAL_RUN_BEGIN: "journal/runBegin",
  JOURNAL_RUN_END: "journal/runEnd",
  JOURNAL_STEP_BEGIN: "journal/stepBegin",
  JOURNAL_STEP_PROBED: "journal/stepProbed",
  JOURNAL_STEP_COMPLETE: "journal/stepComplete",
} as const;

export const PluginHandshakeParamsSchema = z.object({
  hostProtocolVersion: SemverSchema,
});

export const PluginHandshakeResultSchema = z.object({
  manifest: PluginManifestSchema,
});

export const PluginShutdownParamsSchema = z.object({
  reason: z.string().optional(),
});

export const PluginShutdownResultSchema = z.object({
  ok: z.literal(true),
});

export const DriverCanHandleParamsSchema = z.object({
  target: TargetDescriptorSchema,
});

export const DriverCanHandleResultSchema = z.object({
  score: CanHandleScoreSchema,
});

export const DriverListTargetsParamsSchema = z.object({});

export const DriverListTargetsResultSchema = z.object({
  targets: z.array(TargetDescriptorSchema),
});

export const DriverSnapshotParamsSchema = z.object({
  targetId: z.string().min(1),
  opts: SnapshotOptionsSchema.optional(),
});

export const DriverSnapshotResultSchema = SnapshotResultSchema;

export const DriverQueryParamsSchema = z.object({
  targetId: z.string().min(1),
  parsedSelector: ParsedSelectorSchema,
});

export const DriverQueryResultSchema = z.object({
  nodes: z.array(UiNodeSchema),
});

export const DriverPerformParamsSchema = z.object({
  targetId: z.string().min(1),
  ref: z.string().min(1),
  action: ActionRequestSchema,
});

export const DriverPerformResultSchema = ActionResultSchema;

export const DriverCaptureScreenshotParamsSchema = z.object({
  targetId: z.string().min(1),
  region: RectSchema.optional(),
  /** Hide fields that received a secret (drivers declaring `redactedScreenshots`, PH1-T09). */
  redactSensitive: z.boolean().optional(),
});

export const DriverCaptureScreenshotResultSchema = z.object({
  mimeType: z.enum(["image/png", "image/jpeg"]),
  dataBase64: z.string().min(1),
});

export const HooksInvokeParamsSchema = z.object({
  hook: HookNameSchema,
  runId: z.string().min(1),
  stepId: z.string().min(1).optional(),
  targetId: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

export const HooksInvokeResultSchema = z.object({
  ok: z.literal(true),
});

export const SecretsResolveParamsSchema = z.object({
  name: z.string().min(1),
});

export const SecretsResolveResultSchema = z.object({
  value: z.string(),
});

/** Calls one method of a service provided by a stdio plugin (ADR-006). */
export const ServiceCallParamsSchema = z.object({
  service: ServiceNameSchema,
  method: ServiceMethodNameSchema,
  args: z.array(z.unknown()),
});

export const ServiceCallResultSchema = z.object({
  value: z.unknown(),
});

// ---------------------------------------------------------------------------
// Step journal over RPC (ADR-004 §2.6): a step body runs in another process (Python), and its result is
// journaled by the kernel. The client asks before each step and reports the result before the next one.
// ---------------------------------------------------------------------------

export const JournalRunIdSchema = z.string().min(1);
export const JournalStepNameSchema = z.string().min(1);

/** How a step stays safe when interrupted; `check: true` means the client can run a read-only probe. */
export const JournalStepPolicySchema = z.object({
  readOnly: z.boolean().optional(),
  idempotencyKey: z.string().min(1).optional(),
  retry: z.literal("never").optional(),
  check: z.boolean().optional(),
});

export const JournalRunStatusSchema = z.enum(["running", "completed", "paused", "failed"]);

export const JournalRunBeginParamsSchema = z.object({
  runId: JournalRunIdSchema,
  /** Who and what the run belongs to (ADR-007 §2.4); recorded when the run starts and checked when it resumes. */
  identity: RunIdentitySchema.optional(),
});

export const JournalRunBeginResultSchema = z.object({
  status: JournalRunStatusSchema,
  resumed: z.boolean(),
  result: z.json().optional(),
  reason: z.string().optional(),
  pausedStep: z.string().optional(),
});

export const JournalRunEndParamsSchema = z.object({
  runId: JournalRunIdSchema,
  outcome: z.discriminatedUnion("status", [
    z.object({ status: z.literal("completed"), result: z.json() }),
    z.object({ status: z.literal("failed"), error: z.string(), step: JournalStepNameSchema.optional() }),
  ]),
});

export const JournalStepBeginParamsSchema = z.object({
  runId: JournalRunIdSchema,
  /** 0-based position of the step in the run; journaled to detect non-deterministic workflow code. */
  seq: z.number().int().min(0),
  name: JournalStepNameSchema,
  policy: JournalStepPolicySchema.optional(),
});

/** replay: return this result without running; run: run the body; probe: run the check; pause: stop the run. */
export const JournalStepDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("replay"), result: z.json() }).meta({ title: "ReplayDecision" }),
  z.object({ decision: z.literal("run"), attempt: z.number().int().min(1) }).meta({ title: "RunDecision" }),
  z.object({ decision: z.literal("probe") }).meta({ title: "ProbeDecision" }),
  z.object({ decision: z.literal("pause"), reason: z.string() }).meta({ title: "PauseDecision" }),
]);

export const JournalStepProbedParamsSchema = z.object({
  runId: JournalRunIdSchema,
  name: JournalStepNameSchema,
  done: z.boolean(),
  result: z.json().optional(),
});

export const JournalStepCompleteParamsSchema = z.object({
  runId: JournalRunIdSchema,
  name: JournalStepNameSchema,
  result: z.json(),
});

export const JournalOkResultSchema = z.object({ ok: z.literal(true) });

/**
 * Strongly typed discriminated union of all Taskwright protocol JSON-RPC
 * requests over stdio.
 */
export const ProtocolRpcRequestSchema = z.discriminatedUnion("method", [
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.PLUGIN_HANDSHAKE),
    params: PluginHandshakeParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.PLUGIN_SHUTDOWN),
    params: PluginShutdownParamsSchema.optional(),
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.DRIVER_CAN_HANDLE),
    params: DriverCanHandleParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.DRIVER_LIST_TARGETS),
    params: DriverListTargetsParamsSchema.optional(),
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.DRIVER_SNAPSHOT),
    params: DriverSnapshotParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.DRIVER_QUERY),
    params: DriverQueryParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.DRIVER_PERFORM),
    params: DriverPerformParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.DRIVER_CAPTURE_SCREENSHOT),
    params: DriverCaptureScreenshotParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.HOOKS_INVOKE),
    params: HooksInvokeParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.SECRETS_RESOLVE),
    params: SecretsResolveParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.SERVICE_CALL),
    params: ServiceCallParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.JOURNAL_RUN_BEGIN),
    params: JournalRunBeginParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.JOURNAL_RUN_END),
    params: JournalRunEndParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.JOURNAL_STEP_BEGIN),
    params: JournalStepBeginParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.JOURNAL_STEP_PROBED),
    params: JournalStepProbedParamsSchema,
  }),
  z.object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(PROTOCOL_METHODS.JOURNAL_STEP_COMPLETE),
    params: JournalStepCompleteParamsSchema,
  }),
]);

export type ProtocolRpcRequest = z.infer<typeof ProtocolRpcRequestSchema>;
