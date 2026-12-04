import { z } from "zod";
import type { ServiceLookup } from "./services.js";

/**
 * The `llm` service (ADR-006, CAP-28, PH1-T17): model calls for AI steps (`ai.extract`, `ai.classify`) and, later,
 * healing. A provider plugin (the AI SDK adapter, a coding-agent CLI, a local model) implements one method: give the
 * model a prompt and a JSON Schema, get back a JSON value. The contract is JSON in and JSON out, so the Python SDK and
 * out-of-process providers use it unchanged; the SDK validates the value against the flow's Zod or Pydantic schema.
 */
export const LLM_SERVICE = "llm";
/** 0.x: may still change before the public alpha. */
export const LLM_CONTRACT_VERSION = "0.1.0";

export const LlmGenerateRequestSchema = z.object({
  /** Instructions for the model (the task); never holds secret values. */
  system: z.string().optional(),
  /** The input to work on, already masked by the kernel (Threat Model T1). */
  prompt: z.string(),
  /** A JSON Schema (an object schema) the answer must match. */
  schema: z.record(z.string(), z.unknown()),
  /** A short name for the schema, which some providers show the model. */
  schemaName: z.string().optional(),
  /** Overrides the provider's configured model for this call. */
  model: z.string().min(1).optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});
export type LlmGenerateRequest = z.infer<typeof LlmGenerateRequestSchema>;

export const LlmUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
});
export type LlmUsage = z.infer<typeof LlmUsageSchema>;

export const LlmGenerateResultSchema = z.object({
  /** The model's answer, parsed from JSON; the caller validates it against its own schema. */
  object: z.unknown(),
  /** `provider:model`, as recorded on the `model.called` event, e.g. `anthropic:claude-haiku-5-5`. */
  model: z.string().min(1),
  usage: LlmUsageSchema.optional(),
  /** Estimated cost, when the provider is configured with prices; providers never guess prices. */
  costUsd: z.number().finite().nonnegative().optional(),
});
export type LlmGenerateResult = z.infer<typeof LlmGenerateResultSchema>;

export interface LlmService {
  generateObject(request: LlmGenerateRequest): Promise<LlmGenerateResult>;
}

/** Prices per million tokens, configured by the user: they change too often to ship. */
export const LlmPricingSchema = z.object({
  inputPerMTok: z.number().finite().nonnegative(),
  outputPerMTok: z.number().finite().nonnegative(),
});
export type LlmPricing = z.infer<typeof LlmPricingSchema>;

/** The cost of one call at `pricing`, or undefined when either side is unknown. */
export function llmCost(usage: LlmUsage | undefined, pricing: LlmPricing | undefined): number | undefined {
  if (!pricing || usage?.inputTokens === undefined || usage.outputTokens === undefined) return undefined;
  const cost = (usage.inputTokens * pricing.inputPerMTok + usage.outputTokens * pricing.outputPerMTok) / 1_000_000;
  return Number(cost.toFixed(6));
}

/** The loaded `llm` service, if any. */
export function findLlmService(services: ServiceLookup): LlmService | undefined {
  if (!services.has(LLM_SERVICE)) return undefined;
  return services.get(LLM_SERVICE, { contract: `^${LLM_CONTRACT_VERSION}` }) as unknown as LlmService;
}
