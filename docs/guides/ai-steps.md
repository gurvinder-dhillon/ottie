---
title: "AI steps and model providers"
---

<Badge type="info" text="Guide" /> <Badge type="tip" text="PH1-T17" /> <Badge type="tip" text="CAP-28" /> <Badge type="warning" text="Pre-alpha" />

# AI steps and model providers

Ottie uses AI in two places, and they are paid for differently.

| | Writing automations | AI steps in a running flow |
| --- | --- | --- |
| What | Your coding agent (Claude Code, Codex, opencode, Cursor…) writes the flow, using the authoring MCP server | A step that needs judgement every time it runs: `ctx.ai.extract`, `ctx.ai.classify` |
| Who calls the model | The coding agent, on your own login | The flow, through the project's model provider |
| Cost | Your coding agent's plan; Ottie makes no model call | Each call, on your API key, cloud account or local model |

Both SDKs have them: TypeScript with Zod schemas, and [Python with Pydantic models](#ai-steps-in-python).

Everything else in a flow, the clicks, typing and API calls, runs without a model: selectors come from the lockfile, and healing tries free strategies first. A run that uses no AI step reports `model_calls: 0`.

## Write an AI step

```ts
import { workflow, z } from "@ottie-ai/sdk";

const Invoice = z.object({ number: z.string(), total: z.number(), currency: z.enum(["EUR", "USD"]) });

export default workflow({
  id: "finance.read-invoice",
  input: z.object({ email: z.string() }),
  async run(ctx, input) {
    const route = await ctx.ai.classify("route", {
      input: input.email,
      labels: ["invoice", "complaint", "other"],
    });
    if (route.label !== "invoice") return { skipped: route.label };

    const invoice = await ctx.ai.extract("read-invoice", {
      input: input.email,
      schema: Invoice,
      instructions: "total is the amount due, with tax.",
      minConfidence: 0.8,
    });
    return invoice.data; // typed from the schema: { number: string; total: number; currency: "EUR" | "USD" }
  },
});
```

In a flow written with `step()` and `workflow(id, fn)`, take `ai` from the run's context: `const { ai } = flowContext();`, then `ai.classify(…)` and `ai.extract(…)` as above. Call them from the workflow function, not inside another step.

- **`extract(name, { input, schema })`** returns `{ data, confidence }`. `data` is validated against the Zod schema; an answer that does not match fails the step.
- **`classify(name, { input, labels })`** returns `{ label, confidence }`, and the label is always one of `labels`.
- **Options for both:** `instructions` (what the fields mean), `model` (another model of the same provider for this step), `minConfidence` and `maxOutputTokens`.
- **Confidence** is the model's own estimate, from 0 to 1. It is not a calibrated probability. Use `minConfidence` as a threshold that fails the step, and a post-condition or a person for decisions that matter.

### What every AI step does

- **It is a journaled step.** A resumed or replayed run returns the journaled answer and never pays for the call again.
- **It is counted.** Each call records a `model.called` event with the model, tokens and, when you configure prices, the cost. They show in `ottie runs`, the trace viewer and the run summary (`model_calls`, `cost_usd`). A call that fails records `model.failed` and is not counted.
- **It is limited.** A run makes at most `modelCallBudget` model calls over all its attempts (default 50). A step that would go over fails with `ModelCallBudgetError` instead of spending.
- **It never sends secrets.** The input and instructions are masked before they leave the process, like errors and traces (Threat Model T1).

## Choose a model provider

Add the provider plugin to `ottie.config.json`. It wraps the [Vercel AI SDK](https://ai-sdk.dev) (ADR-006).

```bash
npm install @ottie-ai/llm-ai-sdk
```

```json
{
  "plugins": [
    {
      "package": "@ottie-ai/llm-ai-sdk",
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

| `provider` | Service | Key, when `apiKey` is not set | Other options |
| --- | --- | --- | --- |
| `anthropic` | Anthropic API | `ANTHROPIC_API_KEY` | `baseURL` |
| `openai` | OpenAI API | `OPENAI_API_KEY` | `baseURL` |
| `google` | Google Gemini API | `GOOGLE_GENERATIVE_AI_API_KEY` | `baseURL` |
| `bedrock` | AWS Bedrock | the usual AWS credentials, or `accessKeyId`, `secretAccessKey`, `sessionToken` as secret references | `region` |
| `azure` | Microsoft Azure OpenAI (`model` is the deployment name) | `AZURE_API_KEY` | `resourceName`, `apiVersion`, `baseURL` |
| `github` | GitHub Models | `GITHUB_TOKEN` (a token with the `models` permission) | `baseURL` |
| `ollama` | Ollama on this machine, `http://localhost:11434/v1` | none | `baseURL` |
| `openai-compatible` | Any OpenAI-compatible server: LM Studio, vLLM, LiteLLM, OpenRouter… | `apiKey` if the server needs one | `baseURL` (required), `name` |
| `gateway` | Vercel AI Gateway | `AI_GATEWAY_API_KEY` | |
| `module` | Any other AI SDK provider package, e.g. `@ai-sdk/mistral` (install it in the project) | the package's own | `module`, `factory` |

Every provider also takes `maxRetries` (default 2), `timeoutMs` (default 120 000) and `pricing`.

- **Keys:** `apiKey` is always a `{ "$secret": "NAME" }` reference, resolved by the secrets service (environment variables by default, or the keychain or a vault). A literal key in the config is refused.
- **Free and private:** with `ollama` or `openai-compatible`, nothing leaves your network, and calls cost nothing.

### Costs and budgets

- **Prices:** Ottie never guesses prices; they change too often. To see costs, add yours per model:

  ```json
  "pricing": { "claude-haiku-5-5": { "inputPerMTok": 1, "outputPerMTok": 5 } }
  ```

- **Budget per environment:** `modelCallBudget` is a setting, so an environment profile can change it. `0` turns AI steps off, for example in `prod` until a flow has been reviewed:

  ```json
  "environments": { "prod": { "settings": { "modelCallBudget": 0 } } }
  ```

- **Keep calls few:** extract several fields in one `extract` call rather than one call per field, and start with a small, cheap model.

## Test flows that use AI steps

Tests should not call a live model. Register an `llm` provider that replays recorded answers:

```ts
import { LLM_CONTRACT_VERSION, LLM_SERVICE, defineService, definePlugin } from "@ottie-ai/protocol";

const answers = [{ object: { label: "invoice", confidence: 0.97 } }];
const recordedLlm = definePlugin({
  id: "recorded-llm",
  provides: {
    services: [
      defineService(LLM_SERVICE, LLM_CONTRACT_VERSION, {
        generateObject: async () => ({ model: "recorded:model", ...answers.shift() }),
      }),
    ],
  },
});
// createLocalRuntime({ plugins: [recordedLlm] }), or kernel.registerPlugin(recordedLlm)
```

Ottie's own tests do the same: the SDK with recorded answers, and each provider with recorded HTTP responses.

## Try it with your coding agent (local development)

To try AI steps on your laptop without an API key, `@ottie-ai/llm-agent-cli` runs a coding-agent CLI you are already logged in to:

```json
{
  "plugins": [{ "package": "@ottie-ai/llm-agent-cli", "options": { "agent": "claude-code", "model": "haiku" } }]
}
```

| `agent` | Runs | How it is kept to answering only | Checked |
| --- | --- | --- | --- |
| `claude-code` | `claude -p --output-format json --json-schema …` | `--tools ""`, `--strict-mcp-config`, `--no-session-persistence` | live call, 2026-12-03 |
| `codex` | `codex exec --output-schema … -o …` | `--sandbox read-only`, `--ephemeral` | Codex docs only |
| `gemini` | `gemini -p … --output-format json` | `--approval-mode default` (no tool runs without a person) | Gemini CLI docs only |
| `antigravity` | `agy --print … --output-format json --json-schema …` | `--mode plan`, `--disable-slash-commands` | live call, 2026-12-03 |
| `opencode` | `opencode run --format json` | `--agent plan` (the built-in agent without edits) | live call, 2026-12-03 |
| `pi` | `pi -p` | `--no-tools`, `--no-session`, no extensions, skills, MCP or context files | live call, 2026-12-03 |
| `copilot` | `copilot -p … -s` | `--available-tools ""`, no custom instructions or built-in MCP servers, `--no-ask-user` | live call, 2026-12-03 |
| `cursor` | `cursor-agent -p --output-format json` | no `--force`, so no file changes are applied | not checked: Cursor's docs could not be read |
| `custom` | any `command` and `args` (`{prompt}` is replaced, otherwise the prompt goes on stdin) | your flags | |

- **Every call:** a new empty folder as the working directory, removed afterwards; no shell, so nothing in a prompt runs as a command; the prompt tells the agent to use no tools; the answer's JSON is found in whatever the agent prints, then validated by the step.
- **Options:** `model` (in the agent's own naming), `command` (when the executable has another name or is not on `PATH`), `timeoutMs` (default 300 000).
- **Local development only.** These CLIs are slow to start, rate-limited and need you logged in, and their plans are for personal, interactive use. The plugin refuses to run when `CI` is set, unless you set `"allowInCI": true` after checking your agent's terms. Use `@ottie-ai/llm-ai-sdk` for scheduled and production runs.
- **What is counted:** calls and, for Claude Code, tokens. No cost is reported: your agent's plan pays.
- **Privacy:** some agents take the prompt as a command-line argument, which other users of the same machine can see in the process list. The input is masked of secrets first, as always.

## AI steps in Python

The Python SDK has the same steps, with Pydantic models. The model call happens in the kernel, so Python flows use the same providers, masking, budget and `model.called` events as TypeScript ones, and the model is asked exactly the same thing.

```python
from typing import Literal

from pydantic import BaseModel
from ottie import workflow


class Invoice(BaseModel):
    number: str
    total: float
    currency: Literal["EUR", "USD"]


@workflow(id="finance.read-invoice")
def read_invoice(ctx, data):
    route = ctx.ai.classify("route", input=data["email"], labels=["invoice", "complaint", "other"])
    if route.label != "invoice":
        return {"skipped": route.label}
    invoice = ctx.ai.extract("read-invoice", input=data["email"], schema=Invoice, min_confidence=0.8)
    return invoice.data.model_dump()  # invoice.data is an Invoice instance
```

- **`extract(name, *, input, schema)`** returns `Extracted(data, confidence)`. `schema` is a Pydantic model, or any type Pydantic validates, such as `list[Invoice]`. An answer that does not match raises `AiOutputError`, and the call is still counted.
- **`classify(name, *, input, labels)`** returns `Classified(label, confidence)`.
- **Options for both:** `instructions`, `model`, `min_confidence` (`LowConfidenceError` below it) and `max_output_tokens`.
- **Errors from the kernel:** `LlmUnavailableError` when no provider is configured, and `ModelCallBudgetError` when the run has used its budget.
- **Async:** with `AsyncRuntime`, `await ctx.ai.extract(...)`.
