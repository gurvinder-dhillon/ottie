// SPDX-License-Identifier: Apache-2.0
// The kernel protocol (PH1-T01): what an SDK client in another language (Python first) sends to the TypeScript kernel
// over stdio, one JSON-RPC 2.0 message per line. The client runs the flow's own code (its step bodies, checks and
// post-conditions); the kernel journals steps (the `journal/*` methods, ADR-004), drives targets and resolves secrets.
// Secret values never cross this boundary: a client passes `{ "$secret": name }` and the driver resolves it.

import { z } from "zod";
import { ActionRequestSchema } from "./actions.js";
import { JournalRunIdSchema, JournalStepNameSchema } from "./rpc.js";
import { RunEventSchema } from "./events.js";
import { LlmGenerateResultSchema } from "./llm.js";

/** Bumped when a client must change; the client checks it in `kernel/hello`. */
export const KERNEL_PROTOCOL_VERSION = "0.1.0";

export const KERNEL_METHODS = {
  HELLO: "kernel/hello",
  /** Options of one run that live in the kernel: its selector lockfile, for healing (ADR-005). */
  RUN_CONFIGURE: "run/configure",
  /** A step body threw: the error is recorded (masked) and the step stays unfinished (ADR-004). */
  JOURNAL_STEP_FAILED: "journal/stepFailed",
  JOURNAL_EVENTS: "journal/events",
  TARGET_OPEN_WEB: "target/openWeb",
  TARGET_LAUNCH_DESKTOP: "target/launchDesktop",
  TARGET_CLOSE: "target/close",
  LOCATOR_PERFORM: "locator/perform",
  LOCATOR_WAIT_FOR: "locator/waitFor",
  LOCATOR_TEXT_CONTENT: "locator/textContent",
  LOCATOR_COUNT: "locator/count",
  /** One model call for an AI step (PH1-T17): the kernel holds the provider, the masking and the run's budget. */
  AI_GENERATE: "ai/generate",
} as const;

export const KernelHelloParamsSchema = z.object({
  /** The client's own name and version, for logs. */
  client: z.string().min(1),
  protocolVersion: z.string().min(1),
});

export const KernelHelloResultSchema = z.object({
  protocolVersion: z.literal(KERNEL_PROTOCOL_VERSION),
  kernelVersion: z.string(),
  /** Driver ids loaded from the project configuration. */
  drivers: z.array(z.string()),
});

export const RunConfigureParamsSchema = z.object({
  runId: JournalRunIdSchema,
  flowId: z.string().min(1),
  lockfile: z
    .object({
      /** The flow's file: its lockfile sits next to it (`invoice.py` -> `invoice.lock.json`, ADR-005 §2.1). */
      flowPath: z.string().min(1),
      environment: z.string().min(1).optional(),
      /** Local development only: record fingerprints and write accepted heals (ADR-005 §7). */
      update: z.boolean().optional(),
    })
    .optional(),
});

export const JournalStepFailedParamsSchema = z.object({
  runId: JournalRunIdSchema,
  name: JournalStepNameSchema,
  error: z.string(),
});

export const JournalEventsParamsSchema = z.object({ runId: JournalRunIdSchema });
export const JournalEventsResultSchema = z.object({ events: z.array(RunEventSchema) });

/** Which run and step an action belongs to, so the kernel records it as a run event. */
export const KernelRunContextSchema = z.object({
  runId: JournalRunIdSchema.optional(),
  step: JournalStepNameSchema.optional(),
  /** The client's code location, `file:line:column` (PH1-T09). */
  location: z.string().min(1).optional(),
  /** Whether the current step declares a post-condition: a heal is only used in such a step (ADR-005 §7). */
  hasPostCondition: z.boolean().optional(),
});

export const TargetOpenWebParamsSchema = KernelRunContextSchema.extend({ url: z.string().min(1) });

export const TargetLaunchDesktopParamsSchema = KernelRunContextSchema.extend({
  app: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  /** The desktop driver to launch with, by id (default: the runtime's desktop driver). */
  driverId: z.string().min(1).optional(),
  /** Options only that driver understands, passed to its `launchApp`. */
  driverOptions: z.record(z.string(), z.unknown()).optional(),
});

export const TargetOpenedResultSchema = z.object({
  targetId: z.string().min(1),
  kind: z.string(),
  title: z.string().optional(),
});

export const TargetCloseParamsSchema = z.object({ targetId: z.string().min(1) });

const LocatorBaseSchema = KernelRunContextSchema.extend({
  targetId: z.string().min(1),
  selector: z.string().min(1),
  timeoutMs: z.number().int().positive().optional(),
});

export const LocatorPerformParamsSchema = LocatorBaseSchema.extend({ action: ActionRequestSchema });
export const LocatorPerformResultSchema = z.object({ value: z.json().optional() });

export const LocatorWaitForParamsSchema = LocatorBaseSchema.extend({
  state: z.enum(["visible", "hidden", "attached", "detached"]).optional(),
  /** A substring the element's text must contain. */
  hasText: z.string().optional(),
  /** A regular expression (JavaScript syntax) the element's text must match. */
  hasTextPattern: z.string().optional(),
});

export const LocatorTextContentResultSchema = z.object({ text: z.string() });
export const LocatorCountResultSchema = z.object({ count: z.number().int().min(0) });

export const AiGenerateParamsSchema = z.object({
  runId: JournalRunIdSchema,
  step: JournalStepNameSchema,
  /** Which AI step: the kernel adds the same instructions the TypeScript SDK uses. */
  kind: z.enum(["extract", "classify"]),
  /** What to work on: text, or a JSON value. The kernel masks it before it leaves the process. */
  input: z.union([z.string(), z.json()]),
  instructions: z.string().optional(),
  /** The JSON Schema of the answer (`{ data, confidence }` or `{ label, confidence }`); the client validates it. */
  schema: z.record(z.string(), z.unknown()),
  model: z.string().min(1).optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});
export const AiGenerateResultSchema = LlmGenerateResultSchema;

/** Error codes a client can act on (JSON-RPC `error.data.code`). */
export const KernelErrorCodeSchema = z.enum([
  "LOCATOR_TIMEOUT",
  "STRICT_MODE_VIOLATION",
  "ACTION_FAILED",
  "DRIVER_UNAVAILABLE",
  "TARGET_NOT_FOUND",
  "RUN_LEASED",
  "LEASE_LOST",
  "INVALID",
  /** AI steps: no model provider is configured, or the run used its model-call budget (PH1-T17). */
  "LLM_UNAVAILABLE",
  "MODEL_CALL_BUDGET",
]);
export type KernelErrorCode = z.infer<typeof KernelErrorCodeSchema>;

const request = <M extends string, P extends z.ZodType>(method: M, params: P) =>
  z.object({ jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number()]), method: z.literal(method), params });

/** Every request a client may send to the kernel (the `journal/*` methods of the plugin protocol included). */
export const KernelRpcRequestSchema = z.discriminatedUnion("method", [
  request(KERNEL_METHODS.HELLO, KernelHelloParamsSchema),
  request(KERNEL_METHODS.RUN_CONFIGURE, RunConfigureParamsSchema),
  request(KERNEL_METHODS.JOURNAL_STEP_FAILED, JournalStepFailedParamsSchema),
  request(KERNEL_METHODS.JOURNAL_EVENTS, JournalEventsParamsSchema),
  request(KERNEL_METHODS.TARGET_OPEN_WEB, TargetOpenWebParamsSchema),
  request(KERNEL_METHODS.TARGET_LAUNCH_DESKTOP, TargetLaunchDesktopParamsSchema),
  request(KERNEL_METHODS.TARGET_CLOSE, TargetCloseParamsSchema),
  request(KERNEL_METHODS.LOCATOR_PERFORM, LocatorPerformParamsSchema),
  request(KERNEL_METHODS.LOCATOR_WAIT_FOR, LocatorWaitForParamsSchema),
  request(KERNEL_METHODS.LOCATOR_TEXT_CONTENT, LocatorBaseSchema),
  request(KERNEL_METHODS.LOCATOR_COUNT, LocatorBaseSchema),
  request(KERNEL_METHODS.AI_GENERATE, AiGenerateParamsSchema),
]);
export type KernelRpcRequest = z.infer<typeof KernelRpcRequestSchema>;
