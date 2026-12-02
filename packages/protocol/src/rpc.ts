import { z } from "zod";
import { ActionRequestSchema, ActionResultSchema } from "./actions.js";
import { CanHandleScoreSchema, SnapshotOptionsSchema, SnapshotResultSchema } from "./driver.js";
import { HookNameSchema, PluginManifestSchema } from "./plugin.js";
import { ServiceMethodNameSchema, ServiceNameSchema } from "./services.js";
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
]);

export type ProtocolRpcRequest = z.infer<typeof ProtocolRpcRequestSchema>;
