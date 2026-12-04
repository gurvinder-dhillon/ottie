# @taskwright/llm-ai-sdk

The model provider for Taskwright AI steps (`ctx.ai.extract`, `ctx.ai.classify`; PH1-T17). It implements the `llm` service on the [Vercel AI SDK](https://ai-sdk.dev), as a thin adapter (ADR-006).

**Supported:** Anthropic, OpenAI, Google Gemini, AWS Bedrock, Microsoft Azure OpenAI, GitHub Models, Ollama, any OpenAI-compatible server (LM Studio, vLLM, LiteLLM, OpenRouter), the Vercel AI Gateway, and any other AI SDK provider package (`"provider": "module"`).

```bash
npm install @taskwright/llm-ai-sdk
```

```json
{
  "plugins": [
    {
      "package": "@taskwright/llm-ai-sdk",
      "options": {
        "provider": "anthropic",
        "model": "claude-haiku-5-5",
        "apiKey": { "$secret": "ANTHROPIC_API_KEY" }
      }
    }
  ],
  "settings": { "modelCallBudget": 20 }
}
```

- **Keys:** `apiKey` is a `{ "$secret": "NAME" }` reference, resolved by the secrets service. Without it, the provider's usual variable is used (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `AZURE_API_KEY`, `GITHUB_TOKEN`, the AWS credentials). Literal keys in the config are refused.
- **Costs:** each call reports its tokens. Add `pricing` per model (`{ "inputPerMTok": 1, "outputPerMTok": 5 }`) to see costs; no prices are guessed.
- **Local and free:** `"provider": "ollama"` (default `http://localhost:11434/v1`) or `"openai-compatible"` with a `baseURL`.

Each provider's options are listed in the guide [AI steps and model providers](../../docs/guides/ai-steps.md).

## Tests

No test calls a live model. Each provider runs its real AI SDK code against recorded HTTP responses, and an end-to-end test loads the plugin from `taskwright.config.json` and calls a local OpenAI-compatible server.

Licence: Apache-2.0.
