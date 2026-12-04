// SPDX-License-Identifier: Apache-2.0
// AI steps (CAP-28, PH1-T17): `ctx.ai.extract` and `ctx.ai.classify`. Each is a journaled step that makes one call to
// the `llm` service, validates the answer against the flow's Zod schema, and records a `model.called` event (model,
// tokens, cost). A resumed run returns the journaled answer and never pays for the call again.

import { performance } from "node:perf_hooks";
import { findLlmService, z } from "@taskwright/protocol";
import type { LlmGenerateRequest, LlmGenerateResult, RunEventInput, ServiceLookup } from "@taskwright/protocol";
import type { Json } from "@taskwright/journal";
import type { FlowContext } from "./workflow.js";

/** At most this many model calls per run, over all its attempts, unless the runtime says otherwise. */
export const DEFAULT_MODEL_CALL_BUDGET = 50;

/** No `llm` service is loaded: the project has no model provider configured. */
export class AiProviderMissingError extends Error {
  constructor() {
    super(
      "AI steps need a model provider, and none is configured. Add one to taskwright.config.json, for example " +
        '{ "package": "@taskwright/llm-ai-sdk", "options": { "provider": "anthropic", "model": "<model id>" } }. ' +
        "See the AI steps guide.",
    );
    this.name = "AiProviderMissingError";
  }
}

/** The run has made as many model calls as its budget allows. */
export class ModelCallBudgetError extends Error {
  constructor(
    readonly step: string,
    readonly budget: number,
  ) {
    super(`step "${step}" needs a model call, but this run has used its budget of ${budget} model calls`);
    this.name = "ModelCallBudgetError";
  }
}

/** The model's answer does not match the schema. The call is still counted. */
export class AiOutputError extends Error {
  constructor(
    readonly step: string,
    readonly issues: readonly string[],
  ) {
    super(`the model's answer for step "${step}" does not match the schema: ${issues.join("; ")}`);
    this.name = "AiOutputError";
  }
}

/** The model's confidence is below the step's `minConfidence`; the step fails instead of using a doubtful answer. */
export class LowConfidenceError extends Error {
  constructor(
    readonly step: string,
    readonly confidence: number,
    readonly minConfidence: number,
  ) {
    super(`the model's confidence for step "${step}" is ${confidence}, below the minimum of ${minConfidence}`);
    this.name = "LowConfidenceError";
  }
}

interface AiStepOptions {
  /** What to work on: text, or a JSON value (sent as JSON). Masked before it leaves the process. */
  readonly input: string | Json;
  /** Extra instructions for the model, for example what each field means. */
  readonly instructions?: string;
  /** Overrides the provider's configured model for this step. */
  readonly model?: string;
  /**
   * Fail the step when the model's confidence is below this (0 to 1). The confidence is the model's own estimate, not
   * a calibrated probability: use it as a threshold, with a post-condition or a person for what matters.
   */
  readonly minConfidence?: number;
  readonly maxOutputTokens?: number;
}

export interface ExtractOptions<S extends z.ZodType> extends AiStepOptions {
  /** The shape of the answer. Its input type is what the model is asked for; the step returns its output type. */
  readonly schema: S;
}

export interface ClassifyOptions<L extends string> extends AiStepOptions {
  /** The labels to choose from; the answer is always exactly one of them. */
  readonly labels: readonly [L, ...L[]];
}

export interface Extracted<T> {
  readonly data: T;
  /** The model's own estimate, 0 to 1, that the answer is right. */
  readonly confidence: number;
}

export interface Classified<L extends string> {
  readonly label: L;
  readonly confidence: number;
}

/** What a flow's `ctx.ai` offers. */
export interface FlowAi {
  /** Extracts data matching `schema` from `input`, in a journaled step named `name`. */
  extract<S extends z.ZodType>(name: string, options: ExtractOptions<S>): Promise<Extracted<z.output<S>>>;
  /** Picks one of `labels` for `input`, in a journaled step named `name`. */
  classify<const L extends string>(name: string, options: ClassifyOptions<L>): Promise<Classified<L>>;
}

/** What one model call needs from its host: the TypeScript runtime, or the kernel serving the Python SDK. */
export interface ModelCallDeps {
  readonly services: ServiceLookup;
  readonly mask: (text: string) => string;
  readonly recordEvent: (event: RunEventInput) => Promise<unknown>;
  /** Model calls this run has made so far, over all its attempts. */
  readonly modelCalls: () => Promise<number>;
  readonly budget: number;
}

export interface AiDeps extends ModelCallDeps {
  readonly step: FlowContext["step"];
}

export type AiStepKind = "extract" | "classify";

const CONFIDENCE = z.number().min(0).max(1);

const EXTRACT_SYSTEM =
  "You extract structured data from the input. Answer with JSON that matches the schema exactly. Put the extracted " +
  'values in "data". Use only what the input says; never invent values. Set "confidence" to a number from 0 to 1: ' +
  "how sure you are that every value in data is right.";
const CLASSIFY_SYSTEM =
  'You classify the input. Answer with JSON that matches the schema exactly: put the one best label in "label", and ' +
  'set "confidence" to a number from 0 to 1: how sure you are that the label is right.';

const SCHEMA_NAME: Record<AiStepKind, string> = { extract: "extraction", classify: "classification" };
const SYSTEM: Record<AiStepKind, string> = { extract: EXTRACT_SYSTEM, classify: CLASSIFY_SYSTEM };

/**
 * The request an AI step sends: the same for both SDKs, so Python and TypeScript ask the model the same thing. The
 * input and instructions are not masked yet; `callModel` masks them.
 */
export function aiRequest(
  kind: AiStepKind,
  options: { input: string | Json; instructions?: string; model?: string; maxOutputTokens?: number },
  schema: Record<string, unknown>,
): LlmGenerateRequest {
  return {
    system: options.instructions ? `${SYSTEM[kind]}\n\n${options.instructions}` : SYSTEM[kind],
    prompt: typeof options.input === "string" ? options.input : JSON.stringify(options.input, null, 2),
    schema,
    schemaName: SCHEMA_NAME[kind],
    ...(options.model ? { model: options.model } : {}),
    ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
  };
}

/**
 * One model call for step `step`: checks there is a provider and budget left, masks the request, calls the `llm`
 * service, and records `model.called` (counted, with tokens and cost) or `model.failed` (not counted).
 */
export async function callModel(
  deps: ModelCallDeps,
  step: string,
  request: LlmGenerateRequest,
): Promise<LlmGenerateResult> {
  const llm = findLlmService(deps.services);
  if (!llm) throw new AiProviderMissingError();
  if ((await deps.modelCalls()) >= deps.budget) throw new ModelCallBudgetError(step, deps.budget);
  const masked: LlmGenerateRequest = {
    ...request,
    prompt: deps.mask(request.prompt),
    ...(request.system !== undefined ? { system: deps.mask(request.system) } : {}),
  };
  const started = performance.now();
  let result: LlmGenerateResult;
  try {
    result = await llm.generateObject(masked);
  } catch (error) {
    await deps.recordEvent({
      type: "model.failed",
      step,
      duration_ms: performance.now() - started,
      error: deps.mask(error instanceof Error ? error.message : String(error)) || "model call failed",
    });
    throw error;
  }
  // The call happened and was paid for, whatever the answer: count it before anyone validates it.
  await deps.recordEvent({
    type: "model.called",
    step,
    model: result.model,
    duration_ms: performance.now() - started,
    ...(result.usage?.inputTokens !== undefined ? { input_tokens: result.usage.inputTokens } : {}),
    ...(result.usage?.outputTokens !== undefined ? { output_tokens: result.usage.outputTokens } : {}),
    ...(result.costUsd !== undefined ? { cost_usd: result.costUsd } : {}),
  });
  return result;
}

export function createAi(deps: AiDeps): FlowAi {
  const run = async (name: string, options: AiStepOptions, answer: z.ZodType, kind: AiStepKind): Promise<Json> => {
    if (options.minConfidence !== undefined && !CONFIDENCE.safeParse(options.minConfidence).success) {
      throw new Error(`minConfidence must be a number from 0 to 1 (step "${name}" has ${options.minConfidence})`);
    }
    // The JSON Schema of what the model must produce: the schema's input side, since the SDK then parses it.
    const request = aiRequest(kind, options, z.toJSONSchema(answer, { io: "input" }) as Record<string, unknown>);

    return deps.step(
      name,
      async () => {
        const result = await callModel(deps, name, request);
        const parsed = answer.safeParse(result.object);
        if (!parsed.success) {
          throw new AiOutputError(
            name,
            parsed.error.issues.map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`),
          );
        }
        const value = parsed.data as { confidence: number };
        if (options.minConfidence !== undefined && value.confidence < options.minConfidence) {
          throw new LowConfidenceError(name, value.confidence, options.minConfidence);
        }
        return value as unknown as Json;
      },
      // A model call changes nothing outside: after an interruption it may run again (and is counted again).
      { readOnly: true },
    ) as Promise<Json>;
  };

  return {
    async extract<S extends z.ZodType>(name: string, options: ExtractOptions<S>) {
      const answer = z.object({ data: options.schema, confidence: CONFIDENCE });
      return (await run(name, options, answer, "extract")) as unknown as Extracted<z.output<S>>;
    },
    async classify<const L extends string>(name: string, options: ClassifyOptions<L>) {
      if (options.labels.length === 0) throw new Error(`classify step "${name}" needs at least one label`);
      const answer = z.object({ label: z.enum(options.labels as [L, ...L[]]), confidence: CONFIDENCE });
      return (await run(name, options, answer, "classify")) as unknown as Classified<L>;
    },
  };
}
