import { describe, expect, it } from "vitest";
import type { LlmGenerateRequest, SecretStoreProvider } from "@taskwright/protocol";
import { GITHUB_MODELS_URL, LlmAiSdkOptionsSchema, OLLAMA_URL, createLlmService } from "./index.js";
import type { LlmAiSdkOptions } from "./index.js";

// PH1-T17: every provider runs its real AI SDK code; only HTTP is replaced, by recorded responses. No network, no key.

const ANSWER = { data: { number: "INV-7", total: 120.5 }, confidence: 0.9 };
const request: LlmGenerateRequest = {
  system: "You extract structured data.",
  prompt: "Invoice INV-7 for EUR 120.50",
  schema: {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: { number: { type: "string" }, total: { type: "number" } },
        required: ["number", "total"],
        additionalProperties: false,
      },
      confidence: { type: "number", minimum: 0, maximum: 1 },
    },
    required: ["data", "confidence"],
    additionalProperties: false,
  },
  schemaName: "extraction",
};

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** Answers like the provider's real API would, for the request it gets. */
function recordedFetch(seen: Seen[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    seen.push({ url, headers, body });
    const text = JSON.stringify(ANSWER);
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

    if (!url.includes("bedrock-runtime") && url.endsWith("/messages")) {
      const tools = (body.tools as { name: string }[] | undefined) ?? [];
      const content = tools.some((t) => t.name === "json")
        ? [{ type: "tool_use", id: "toolu_1", name: "json", input: ANSWER }]
        : [{ type: "text", text }];
      return json({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: body.model,
        content,
        stop_reason: content[0]?.type === "tool_use" ? "tool_use" : "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 200, output_tokens: 30 },
      });
    }
    if (url.includes("/responses")) {
      return json({
        id: "resp_1",
        object: "response",
        created_at: 1_764_800_000,
        model: body.model ?? "deployment",
        status: "completed",
        incomplete_details: null,
        output: [
          {
            type: "message",
            id: "msg_1",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text, annotations: [] }],
          },
        ],
        usage: {
          input_tokens: 200,
          output_tokens: 30,
          total_tokens: 230,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      });
    }
    if (url.includes(":generateContent")) {
      return json({
        candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30, totalTokenCount: 230 },
      });
    }
    if (url.includes("bedrock-runtime")) {
      const tools = ((body.toolConfig as { tools?: { toolSpec: { name: string } }[] } | undefined)?.tools ?? []).map(
        (t) => t.toolSpec.name,
      );
      const content = tools.includes("json")
        ? [{ toolUse: { toolUseId: "tool_1", name: "json", input: ANSWER } }]
        : [{ text }];
      return json({
        output: { message: { role: "assistant", content } },
        stopReason: tools.includes("json") ? "tool_use" : "end_turn",
        usage: { inputTokens: 200, outputTokens: 30, totalTokens: 230 },
        metrics: { latencyMs: 100 },
      });
    }
    if (url.endsWith("/chat/completions")) {
      return json({
        id: "chatcmpl-1",
        object: "chat.completion",
        created: 1_764_800_000,
        model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
      });
    }
    return new Response(`no recorded response for ${url}`, { status: 404 });
  }) as typeof fetch;
}

const secrets = (values: Record<string, string>): SecretStoreProvider => ({
  resolve: (name) =>
    name in values ? Promise.resolve(values[name] as string) : Promise.reject(new Error(`no secret ${name}`)),
});

async function call(options: LlmAiSdkOptions, values: Record<string, string> = {}) {
  const seen: Seen[] = [];
  const service = createLlmService({ options, secretResolver: secrets(values), fetch: recordedFetch(seen) });
  const result = await service.generateObject(request);
  return { result, seen };
}

describe("@taskwright/llm-ai-sdk (PH1-T17)", () => {
  it.each([
    ["anthropic", { provider: "anthropic", model: "claude-haiku-5-5" }, "api.anthropic.com/v1/messages", "x-api-key"],
    ["openai", { provider: "openai", model: "gpt-5-mini" }, "api.openai.com/v1/responses", "authorization"],
    [
      "google",
      { provider: "google", model: "gemini-3-flash" },
      "generativelanguage.googleapis.com/v1beta/models/gemini-3-flash:generateContent",
      "x-goog-api-key",
    ],
    [
      "azure",
      { provider: "azure", model: "my-deployment", resourceName: "acme" },
      "acme.openai.azure.com/openai/v1/responses",
      "api-key",
    ],
    [
      "bedrock",
      { provider: "bedrock", model: "anthropic.claude-haiku-5-5", region: "eu-west-1" },
      "bedrock-runtime.eu-west-1.amazonaws.com/model/anthropic.claude-haiku-5-5/converse",
      "authorization",
    ],
    [
      "github",
      { provider: "github", model: "openai/gpt-5-mini" },
      "models.github.ai/inference/chat/completions",
      "authorization",
    ],
    ["ollama", { provider: "ollama", model: "llama3.2" }, "localhost:11434/v1/chat/completions", undefined],
    [
      "openai-compatible",
      { provider: "openai-compatible", name: "vllm", baseURL: "http://gpu-box:8000/v1", model: "qwen3" },
      "gpu-box:8000/v1/chat/completions",
      "authorization",
    ],
  ] as [string, LlmAiSdkOptions, string, string | undefined][])(
    "%s: sends the prompt and schema to the right endpoint, with the key from the secrets service",
    async (name, options, endpoint, authHeader) => {
      const key = "test-key-not-real-0001";
      const keyed: LlmAiSdkOptions =
        name === "bedrock"
          ? { ...options, accessKeyId: { $secret: "AWS_ID" }, secretAccessKey: { $secret: "AWS_SECRET" } }
          : name === "ollama"
            ? options
            : { ...options, apiKey: { $secret: "LLM_KEY" } };
      const { result, seen } = await call(keyed, { LLM_KEY: key, AWS_ID: "AKIATESTNOTREAL", AWS_SECRET: key });

      expect(result.object).toEqual(ANSWER);
      expect(result.model).toBe(`${name === "openai-compatible" ? "vllm" : name}:${options.model}`);
      expect(result.usage).toEqual({ inputTokens: 200, outputTokens: 30 });
      expect(result.costUsd).toBeUndefined(); // no prices configured, none guessed

      expect(seen).toHaveLength(1);
      const sent = seen[0] as Seen;
      expect(sent.url).toContain(endpoint);
      if (authHeader) expect(sent.headers[authHeader]).toBeTruthy();
      if (authHeader && name !== "bedrock") expect(sent.headers[authHeader]).toContain(key);
      // The input and the schema both reach the model.
      expect(JSON.stringify(sent.body)).toContain("Invoice INV-7 for EUR 120.50");
      expect(JSON.stringify(sent.body)).toContain('"confidence"');
    },
  );

  it("uses GITHUB_TOKEN from the secrets service for GitHub Models, and explains when there is none", async () => {
    const { seen } = await call({ provider: "github", model: "openai/gpt-5-mini" }, { GITHUB_TOKEN: "ghp_test" });
    expect(seen[0]?.url.startsWith(GITHUB_MODELS_URL)).toBe(true);
    expect(seen[0]?.headers.authorization).toBe("Bearer ghp_test");
    await expect(call({ provider: "github", model: "openai/gpt-5-mini" })).rejects.toThrow("GITHUB_TOKEN");
  });

  it("reads the provider's usual key variable through the secrets service, so the masker knows it", async () => {
    const asked: string[] = [];
    const seen: Seen[] = [];
    const service = createLlmService({
      options: { provider: "anthropic", model: "claude-haiku-5-5" },
      secretResolver: {
        resolve: (name) => {
          asked.push(name);
          return Promise.resolve("sk-ant-test-not-real");
        },
      },
      fetch: recordedFetch(seen),
    });
    await service.generateObject(request);
    expect(asked).toEqual(["ANTHROPIC_API_KEY"]);
    expect(seen[0]?.headers["x-api-key"]).toBe("sk-ant-test-not-real");
  });

  it("reports the cost only from prices the project configured", async () => {
    const { result } = await call({
      provider: "ollama",
      model: "llama3.2",
      pricing: { "llama3.2": { inputPerMTok: 1, outputPerMTok: 5 } },
    });
    expect(result.costUsd).toBe(0.00035); // (200 × 1 + 30 × 5) / 1 000 000
    expect(OLLAMA_URL).toBe("http://localhost:11434/v1");
  });

  it("lets a step pick another model of the same provider", async () => {
    const seen: Seen[] = [];
    const service = createLlmService({
      options: { provider: "anthropic", model: "claude-haiku-5-5", apiKey: { $secret: "K" } },
      secretResolver: secrets({ K: "k" }),
      fetch: recordedFetch(seen),
    });
    const result = await service.generateObject({ ...request, model: "claude-sonnet-5-5" });
    expect(result.model).toBe("anthropic:claude-sonnet-5-5");
    expect(seen[0]?.body.model).toBe("claude-sonnet-5-5");
  });

  it("validates the options, and never accepts a literal key", () => {
    expect(() => LlmAiSdkOptionsSchema.parse({ provider: "openai-compatible", model: "m" })).toThrow("baseURL");
    expect(() => LlmAiSdkOptionsSchema.parse({ provider: "module", model: "m" })).toThrow("module");
    expect(() => LlmAiSdkOptionsSchema.parse({ provider: "nope", model: "m" })).toThrow();
    expect(() => LlmAiSdkOptionsSchema.parse({ provider: "openai", model: "m", apiKey: "sk-literal" })).toThrow();
  });

  it("explains how to install a provider package that is missing", async () => {
    await expect(call({ provider: "module", module: "@ai-sdk/not-a-real-provider", model: "m" })).rejects.toThrow(
      "npm install @ai-sdk/not-a-real-provider",
    );
  });

  it("loads any AI SDK provider package by name (here @ai-sdk/openai, by its factory)", async () => {
    const { result, seen } = await call(
      {
        provider: "module",
        module: "@ai-sdk/openai",
        factory: "createOpenAI",
        model: "gpt-5-mini",
        apiKey: { $secret: "K" },
      },
      { K: "k" },
    );
    expect(result.object).toEqual(ANSWER);
    expect(result.model).toBe("module:gpt-5-mini");
    expect(seen[0]?.url).toContain("api.openai.com");
  });
});
