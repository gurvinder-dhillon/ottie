// SPDX-License-Identifier: Apache-2.0
// `@taskwright/llm-ai-sdk` (PH1-T17): the `llm` service on the Vercel AI SDK (ADR-006: `llm` is a wrapped service).
// A thin adapter: the project's config picks a provider and a model, and each AI step becomes one `generateText` call
// with a JSON Schema output. API keys come from the secrets service as `{ "$secret": "NAME" }` references, or from
// the provider's usual environment variable; they are never in config, flows or traces (Threat Model T1).

import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Output, createGateway, generateText, jsonSchema } from "ai";
import type { JSONSchema7, LanguageModel } from "ai";
import { z } from "zod";
import {
  LLM_CONTRACT_VERSION,
  LLM_SERVICE,
  LlmPricingSchema,
  SecretRefSchema,
  definePlugin,
  defineService,
  llmCost,
} from "@taskwright/protocol";
import type {
  DefinedPlugin,
  LlmGenerateRequest,
  LlmGenerateResult,
  LlmService,
  PluginFactoryContext,
  SecretStoreProvider,
} from "@taskwright/protocol";

export const PROVIDERS = [
  "anthropic",
  "openai",
  "google",
  "bedrock",
  "azure",
  "github",
  "ollama",
  "openai-compatible",
  "gateway",
  "module",
] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/** GitHub Models' OpenAI-compatible endpoint; the key is a GitHub token with the `models` permission. */
export const GITHUB_MODELS_URL = "https://models.github.ai/inference";
/** Ollama's OpenAI-compatible endpoint on this machine. */
export const OLLAMA_URL = "http://localhost:11434/v1";

const secret = SecretRefSchema;

export const LlmAiSdkOptionsSchema = z
  .object({
    provider: z.enum(PROVIDERS),
    /** The provider's model id, e.g. `claude-haiku-5-5`, `gpt-5-mini`, `gemini-3-flash`, `llama3.2`. */
    model: z.string().min(1),
    /** The API key, as a secret reference. Without it, the provider reads its usual environment variable. */
    apiKey: secret.optional(),
    /** A different endpoint: a proxy, a regional endpoint, or the server for `openai-compatible`. */
    baseURL: z.url().optional(),
    /** `bedrock`: the AWS region (otherwise `AWS_REGION`). */
    region: z.string().min(1).optional(),
    /** `bedrock`: credentials as secret references (otherwise the usual AWS environment variables). */
    accessKeyId: secret.optional(),
    secretAccessKey: secret.optional(),
    sessionToken: secret.optional(),
    /** `azure`: the Azure OpenAI resource name (otherwise `AZURE_RESOURCE_NAME`), and the API version. */
    resourceName: z.string().min(1).optional(),
    apiVersion: z.string().min(1).optional(),
    /** `openai-compatible`: a name for the server, shown in `model.called` events (default `openai-compatible`). */
    name: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]*$/)
      .optional(),
    /** `module`: any AI SDK provider package (e.g. `@ai-sdk/mistral`), installed next to the project. */
    module: z.string().min(1).optional(),
    /** `module`: the factory to call (default: the package's only `create…` export). */
    factory: z.string().min(1).optional(),
    /** Prices per million tokens by model id, so runs report a cost. Taskwright never guesses prices. */
    pricing: z.record(z.string(), LlmPricingSchema).optional(),
    /** Retries on rate limits and server errors (AI SDK default 2). */
    maxRetries: z.number().int().min(0).max(10).optional(),
    /** Give up on one call after this long (default 120 000 ms). */
    timeoutMs: z.number().int().positive().optional(),
  })
  .superRefine((o, ctx) => {
    if (o.provider === "openai-compatible" && !o.baseURL) {
      ctx.addIssue({ code: "custom", path: ["baseURL"], message: "openai-compatible needs baseURL" });
    }
    if (o.provider === "module" && !o.module) {
      ctx.addIssue({ code: "custom", path: ["module"], message: 'provider "module" needs module (a package name)' });
    }
  });
export type LlmAiSdkOptions = z.input<typeof LlmAiSdkOptionsSchema>;

export interface LlmAiSdkServiceOptions {
  readonly options: LlmAiSdkOptions;
  readonly secretResolver?: SecretStoreProvider;
  /** Replaces the HTTP client of the provider (tests replay recorded responses through it). */
  readonly fetch?: typeof globalThis.fetch;
  /** Where `module` providers are resolved from (default: the current folder). */
  readonly cwd?: string;
}

type ModelFactory = (modelId: string) => LanguageModel;

/** The variable each provider reads its key from (as the AI SDK does). */
const DEFAULT_KEY_ENV: Partial<Record<ProviderName, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  azure: "AZURE_API_KEY",
  gateway: "AI_GATEWAY_API_KEY",
  github: "GITHUB_TOKEN",
};

/** Builds the provider's model factory from config. Keys are resolved here, on the first call, never earlier. */
async function providerFactory(o: z.output<typeof LlmAiSdkOptionsSchema>, s: LlmAiSdkServiceOptions) {
  const resolve = async (ref: { $secret: string } | undefined, fallbackEnv?: string): Promise<string | undefined> => {
    if (ref) {
      if (!s.secretResolver) throw new Error(`secret "${ref.$secret}" cannot be resolved: no secrets service`);
      return s.secretResolver.resolve(ref.$secret);
    }
    if (fallbackEnv && s.secretResolver) {
      try {
        return await s.secretResolver.resolve(fallbackEnv);
      } catch {
        return undefined;
      }
    }
    return undefined;
  };
  const common = {
    ...(o.baseURL ? { baseURL: o.baseURL } : {}),
    ...(s.fetch ? { fetch: s.fetch } : {}),
  };
  // Without `apiKey`, the provider's usual variable is still read through the secrets service when it has it, so the
  // value is registered with the masker; otherwise the provider reads its environment itself.
  const apiKey = await resolve(o.apiKey, DEFAULT_KEY_ENV[o.provider]);
  const key = apiKey ? { apiKey } : {};

  switch (o.provider) {
    case "anthropic":
      return createAnthropic({ ...common, ...key }) as ModelFactory;
    case "openai":
      return createOpenAI({ ...common, ...key }) as ModelFactory;
    case "google":
      return createGoogleGenerativeAI({ ...common, ...key }) as ModelFactory;
    case "azure":
      return createAzure({
        ...common,
        ...key,
        ...(o.resourceName ? { resourceName: o.resourceName } : {}),
        ...(o.apiVersion ? { apiVersion: o.apiVersion } : {}),
      }) as ModelFactory;
    case "bedrock": {
      const [accessKeyId, secretAccessKey, sessionToken] = await Promise.all([
        resolve(o.accessKeyId),
        resolve(o.secretAccessKey),
        resolve(o.sessionToken),
      ]);
      return createAmazonBedrock({
        ...common,
        ...key,
        ...(o.region ? { region: o.region } : {}),
        ...(accessKeyId ? { accessKeyId } : {}),
        ...(secretAccessKey ? { secretAccessKey } : {}),
        ...(sessionToken ? { sessionToken } : {}),
      }) as ModelFactory;
    }
    case "github": {
      const token = apiKey;
      if (!token) {
        throw new Error('GitHub Models needs a token: set GITHUB_TOKEN, or "apiKey": { "$secret": "<NAME>" }');
      }
      const p = createOpenAICompatible({
        name: "github",
        baseURL: o.baseURL ?? GITHUB_MODELS_URL,
        apiKey: token,
        supportsStructuredOutputs: true,
        ...(s.fetch ? { fetch: s.fetch } : {}),
      });
      return ((id: string) => p.chatModel(id)) as ModelFactory;
    }
    case "ollama":
    case "openai-compatible": {
      const p = createOpenAICompatible({
        name: o.provider === "ollama" ? "ollama" : (o.name ?? "openai-compatible"),
        baseURL: o.baseURL ?? OLLAMA_URL,
        ...key,
        supportsStructuredOutputs: true,
        ...(s.fetch ? { fetch: s.fetch } : {}),
      });
      return ((id: string) => p.chatModel(id)) as ModelFactory;
    }
    case "gateway":
      return createGateway({ ...common, ...key }) as unknown as ModelFactory;
    case "module": {
      const name = o.module as string;
      const from = createRequire(join(s.cwd ?? process.cwd(), "package.json"));
      let entry: string;
      try {
        entry = from.resolve(name);
      } catch {
        throw new Error(`the provider package "${name}" is not installed here: npm install ${name}`);
      }
      const mod = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
      const factories = Object.keys(mod).filter((k) => /^create[A-Z]/.test(k) && typeof mod[k] === "function");
      const factory = o.factory ?? (factories.length === 1 ? factories[0] : undefined);
      if (!factory || typeof mod[factory] !== "function") {
        throw new Error(`set "factory" for "${name}": one of ${factories.join(", ") || "(no create… export found)"}`);
      }
      return (mod[factory] as (settings: object) => ModelFactory)({ ...common, ...key });
    }
  }
}

/** The `llm` service, without the plugin wrapper (tests and custom hosts use it directly). */
export function createLlmService(s: LlmAiSdkServiceOptions): LlmService {
  const o = LlmAiSdkOptionsSchema.parse(s.options);
  let factory: Promise<ModelFactory> | undefined;
  const providerId = o.provider === "openai-compatible" ? (o.name ?? "openai-compatible") : o.provider;

  return {
    async generateObject(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
      factory ??= providerFactory(o, s).catch((error: unknown) => {
        factory = undefined; // a missing key can be fixed without restarting
        throw error;
      });
      const modelId = request.model ?? o.model;
      const model = (await factory)(modelId);
      const result = await generateText({
        model,
        ...(request.system ? { instructions: request.system } : {}),
        prompt: request.prompt,
        output: Output.object({
          schema: jsonSchema(request.schema as JSONSchema7),
          ...(request.schemaName ? { name: request.schemaName } : {}),
        }),
        ...(request.maxOutputTokens ? { maxOutputTokens: request.maxOutputTokens } : {}),
        ...(o.maxRetries !== undefined ? { maxRetries: o.maxRetries } : {}),
        abortSignal: AbortSignal.timeout(o.timeoutMs ?? 120_000),
      });
      const usage = {
        ...(result.usage.inputTokens !== undefined ? { inputTokens: result.usage.inputTokens } : {}),
        ...(result.usage.outputTokens !== undefined ? { outputTokens: result.usage.outputTokens } : {}),
      };
      const costUsd = llmCost(usage, o.pricing?.[modelId]);
      return {
        object: result.output as unknown,
        model: `${providerId}:${modelId}`,
        usage,
        ...(costUsd !== undefined ? { costUsd } : {}),
      };
    },
  };
}

/** The plugin, as listed in `taskwright.config.json`: `{ "package": "@taskwright/llm-ai-sdk", "options": {…} }`. */
export function createPlugin(context: PluginFactoryContext<LlmAiSdkOptions>): DefinedPlugin {
  const service = createLlmService({ options: context.options, secretResolver: context.secretResolver });
  return definePlugin({
    id: "llm-ai-sdk",
    version: "0.0.0",
    provides: {
      services: [
        defineService(LLM_SERVICE, LLM_CONTRACT_VERSION, {
          generateObject: (request: LlmGenerateRequest) => service.generateObject(request),
        }),
      ],
    },
  });
}
