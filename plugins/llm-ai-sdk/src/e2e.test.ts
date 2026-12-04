import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalRuntime, workflow, z } from "@taskwright/sdk";

// PH1-T17 end to end: the plugin is loaded from taskwright.config.json, and a flow's AI steps reach a local
// OpenAI-compatible server (standing in for Ollama) over real HTTP. The server replays recorded answers.

const here = dirname(fileURLToPath(import.meta.url));
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

interface Received {
  path: string;
  authorization: string | undefined;
  body: { model: string; messages: { role: string; content: string }[]; response_format?: unknown };
}

async function fakeOllama(answers: unknown[]) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      const body = JSON.parse(raw) as Received["body"];
      received.push({ path: req.url ?? "", authorization: req.headers.authorization, body });
      const answer = answers.shift();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 1_764_800_000,
          model: body.model,
          choices: [
            { index: 0, message: { role: "assistant", content: JSON.stringify(answer) }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 150, completion_tokens: 20, total_tokens: 170 },
        }),
      );
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  cleanup.push(() => new Promise<void>((ok) => server.close(() => ok())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, received };
}

function project(config: object): string {
  // The plugin is linked into the project's node_modules, as `npm install @taskwright/llm-ai-sdk` would put it.
  const dir = mkdtempSync(join(tmpdir(), "tw-llm-e2e-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "node_modules", "@taskwright"), { recursive: true });
  symlinkSync(join(here, ".."), join(dir, "node_modules", "@taskwright", "llm-ai-sdk"), "dir");
  writeFileSync(join(dir, "taskwright.config.json"), JSON.stringify(config));
  return dir;
}

const triage = workflow({
  id: "support.triage",
  input: z.object({ message: z.string() }),
  async run(ctx, input) {
    const kind = await ctx.ai.classify("kind", { input: input.message, labels: ["refund", "complaint", "other"] });
    const order = await ctx.ai.extract("order", {
      input: input.message,
      schema: z.object({ orderId: z.string(), amount: z.number() }),
    });
    return { kind: kind.label, orderId: order.data.orderId, amount: order.data.amount };
  },
});

describe("AI steps through a configured provider, end to end (PH1-T17)", () => {
  it("loads the provider from config, calls the server, journals and counts each call, and masks secrets", async () => {
    const server = await fakeOllama([
      { label: "refund", confidence: 0.95 },
      { data: { orderId: "A-1001", amount: 49.99 }, confidence: 0.9 },
    ]);
    const cwd = project({
      name: "support",
      plugins: [
        {
          package: "@taskwright/llm-ai-sdk",
          options: {
            provider: "ollama",
            baseURL: server.url,
            model: "llama3.2",
            pricing: { "llama3.2": { inputPerMTok: 0, outputPerMTok: 0 } },
          },
        },
      ],
      settings: { modelCallBudget: 5 },
    });
    const secret = "card-4111-not-a-real-secret";
    process.env.TW_E2E_CARD = secret;
    cleanup.push(() => {
      delete process.env.TW_E2E_CARD;
    });

    const runtime = await createLocalRuntime({ cwd });
    cleanup.push(() => runtime.dispose());
    // A secret the flow resolved earlier in the run is registered with the masker, so it can never reach the model.
    await runtime.kernel.createDriverSecretResolver().resolve("TW_E2E_CARD");

    const message = `Please refund order A-1001 (49.99). My card is ${secret}.`;
    const outcome = await runtime.run(triage, { message }, { runId: "e2e-1" });
    expect(outcome).toMatchObject({
      status: "completed",
      result: { kind: "refund", orderId: "A-1001", amount: 49.99 },
    });

    expect(server.received.map((r) => [r.path, r.body.model])).toEqual([
      ["/v1/chat/completions", "llama3.2"],
      ["/v1/chat/completions", "llama3.2"],
    ]);
    expect(server.received[0]?.body.response_format).toMatchObject({ type: "json_schema" });
    const wire = JSON.stringify(server.received);
    expect(wire).toContain("Please refund order A-1001");
    expect(wire).not.toContain(secret);

    const summary = await runtime.eventSummary("e2e-1");
    expect(summary.model_calls).toBe(2);
    expect(summary.cost_usd).toBe(0);
    const calls = (await runtime.events("e2e-1")).filter((e) => e.type === "model.called");
    expect(calls.map((e) => [e.step, e.model, e.input_tokens, e.output_tokens])).toEqual([
      ["kind", "ollama:llama3.2", 150, 20],
      ["order", "ollama:llama3.2", 150, 20],
    ]);

    // Running the same run again replays the journal: no new request reaches the server.
    expect((await runtime.run(triage, { message }, { runId: "e2e-1" })).status).toBe("completed");
    expect(server.received).toHaveLength(2);
  });

  it("honours a profile's modelCallBudget: 0 turns AI steps off in that environment", async () => {
    const server = await fakeOllama([]);
    const cwd = project({
      plugins: [
        { package: "@taskwright/llm-ai-sdk", options: { provider: "ollama", baseURL: server.url, model: "m" } },
      ],
      environments: { prod: { settings: { modelCallBudget: 0 } } },
    });
    const runtime = await createLocalRuntime({ cwd, environment: "prod" });
    cleanup.push(() => runtime.dispose());
    const outcome = await runtime.run(triage, { message: "hi" }, { runId: "e2e-2" });
    expect(outcome.status === "failed" && outcome.error).toContain("budget of 0 model calls");
    expect(server.received).toHaveLength(0);
  });
});
