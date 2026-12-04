import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { LLM_CONTRACT_VERSION, LLM_SERVICE, defineService, definePlugin } from "@taskwright/protocol";
import type { LlmGenerateRequest, LlmGenerateResult } from "@taskwright/protocol";
import {
  AiOutputError,
  AiProviderMissingError,
  LowConfidenceError,
  ModelCallBudgetError,
  createRuntime,
  journalExecutorPlugin,
  workflow,
  z,
} from "./index.js";

// PH1-T17: AI steps. The provider replays recorded answers: no live model, no key, no cost.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Answer = Partial<LlmGenerateResult> & { object: unknown };

/** An `llm` provider that answers from a list, and keeps every request it got. */
function recorded(answers: (Answer | Error)[]) {
  const requests: LlmGenerateRequest[] = [];
  const plugin = definePlugin({
    id: "recorded-llm",
    provides: {
      services: [
        defineService(LLM_SERVICE, LLM_CONTRACT_VERSION, {
          generateObject(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
            requests.push(request);
            const next = answers.shift();
            if (!next) return Promise.reject(new Error("no more recorded answers"));
            if (next instanceof Error) return Promise.reject(next);
            return Promise.resolve({ model: "recorded:model-1", ...next });
          },
        }),
      ],
    },
  });
  return { plugin, requests };
}

async function setup(answers: (Answer | Error)[], opts: { budget?: number; provider?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tw-ai-"));
  dirs.push(dir);
  const kernel = new TaskwrightKernel();
  await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
  const llm = recorded(answers);
  if (opts.provider !== false) await kernel.registerPlugin(llm.plugin);
  const runtime = createRuntime({
    kernel,
    ...(opts.budget !== undefined ? { modelCallBudget: opts.budget } : {}),
  });
  return { kernel, runtime, requests: llm.requests };
}

const Invoice = z.object({ number: z.string(), total: z.number(), currency: z.enum(["EUR", "USD"]) });

const invoiceFlow = workflow({
  id: "finance.read-invoice",
  input: z.object({ email: z.string() }),
  async run(ctx, input) {
    const invoice = await ctx.ai.extract("read-invoice", {
      input: input.email,
      schema: Invoice,
      instructions: "total is the amount due, with tax.",
      minConfidence: 0.6,
    });
    const route = await ctx.ai.classify("route", {
      input: input.email,
      labels: ["invoice", "complaint", "other"],
    });
    // The types follow the schema: invoice.data.total is a number, route.label one of the labels.
    const total: number = invoice.data.total;
    const label: "invoice" | "complaint" | "other" = route.label;
    return { number: invoice.data.number, total, label, confidence: invoice.confidence };
  },
});

const email = "Invoice INV-7 for EUR 120.50 is due on 1 January.";

describe("ctx.ai (PH1-T17)", () => {
  it("extracts and classifies with typed, validated answers, and counts each call with its tokens and cost", async () => {
    const { runtime, requests } = await setup([
      {
        object: { data: { number: "INV-7", total: 120.5, currency: "EUR" }, confidence: 0.92 },
        usage: { inputTokens: 210, outputTokens: 30 },
        costUsd: 0.0012,
      },
      { object: { label: "invoice", confidence: 0.97 }, usage: { inputTokens: 120, outputTokens: 8 } },
    ]);
    const outcome = await runtime.run(invoiceFlow, { email }, { runId: "ai-1" });
    expect(outcome).toMatchObject({
      status: "completed",
      result: { number: "INV-7", total: 120.5, label: "invoice", confidence: 0.92 },
    });

    // What the model was asked: the input, the instructions, and a JSON Schema of the answer.
    expect(requests[0]?.prompt).toBe(email);
    expect(requests[0]?.system).toContain("total is the amount due, with tax.");
    expect(requests[0]?.schema).toMatchObject({
      type: "object",
      required: ["data", "confidence"],
      properties: {
        data: { properties: { currency: { enum: ["EUR", "USD"] } } },
        confidence: { minimum: 0, maximum: 1 },
      },
    });
    expect(requests[1]?.schema).toMatchObject({ properties: { label: { enum: ["invoice", "complaint", "other"] } } });

    const summary = await runtime.eventSummary("ai-1");
    expect(summary.model_calls).toBe(2);
    expect(summary.cost_usd).toBe(0.0012);
    const calls = (await runtime.events("ai-1")).filter((e) => e.type === "model.called");
    expect(calls.map((e) => [e.step, e.model, e.input_tokens, e.output_tokens])).toEqual([
      ["read-invoice", "recorded:model-1", 210, 30],
      ["route", "recorded:model-1", 120, 8],
    ]);
  });

  it("never pays twice: a resumed run returns the journaled answer without calling the model", async () => {
    const answers: Answer[] = [{ object: { data: { number: "INV-7", total: 1, currency: "USD" }, confidence: 0.9 } }];
    const { runtime, requests } = await setup(answers);
    let crash = true;
    const flow = workflow({
      id: "finance.crash-after-extract",
      input: z.object({}),
      async run(ctx) {
        const invoice = await ctx.ai.extract("read", { input: email, schema: Invoice });
        await ctx.step(
          "after",
          () => {
            if (crash) throw new Error("worker died");
            return invoice.data.number;
          },
          { readOnly: true },
        );
        return invoice.data.number;
      },
    });
    expect((await runtime.run(flow, {}, { runId: "ai-2" })).status).toBe("failed");
    crash = false;
    expect(await runtime.run(flow, {}, { runId: "ai-2" })).toMatchObject({ status: "completed", result: "INV-7" });
    expect(requests).toHaveLength(1);
    expect((await runtime.eventSummary("ai-2")).model_calls).toBe(1);
  });

  it("fails the step, still counting the call, when the answer does not match the schema", async () => {
    const { runtime } = await setup([{ object: { data: { number: "INV-7", total: "lots" }, confidence: 0.9 } }]);
    const outcome = await runtime.run(invoiceFlow, { email }, { runId: "ai-3" });
    expect(outcome).toMatchObject({ status: "failed", step: "read-invoice" });
    expect(outcome.status === "failed" && outcome.error).toContain("does not match the schema: data.total");
    expect((await runtime.eventSummary("ai-3")).model_calls).toBe(1);
  });

  it("refuses an answer below minConfidence", async () => {
    const { runtime } = await setup([
      { object: { data: { number: "INV-7", total: 1, currency: "EUR" }, confidence: 0.4 } },
    ]);
    const outcome = await runtime.run(invoiceFlow, { email }, { runId: "ai-4" });
    expect(outcome.status === "failed" && outcome.error).toContain('confidence for step "read-invoice" is 0.4');
    expect(new LowConfidenceError("s", 0.4, 0.6)).toBeInstanceOf(Error);
  });

  it("stops at the run's model-call budget instead of spending", async () => {
    const { runtime, requests } = await setup(
      [{ object: { data: { number: "INV-7", total: 1, currency: "EUR" }, confidence: 0.9 } }],
      { budget: 1 },
    );
    const outcome = await runtime.run(invoiceFlow, { email }, { runId: "ai-5" });
    expect(outcome).toMatchObject({ status: "failed", step: "route" });
    expect(outcome.status === "failed" && outcome.error).toContain("used its budget of 1 model calls");
    expect(requests).toHaveLength(1);

    const off = await setup([], { budget: 0 });
    const blocked = await off.runtime.run(invoiceFlow, { email }, { runId: "ai-5b" });
    expect(blocked.status === "failed" && blocked.error).toContain("budget of 0");
    expect(off.requests).toHaveLength(0);
    expect(new ModelCallBudgetError("s", 0).name).toBe("ModelCallBudgetError");
  });

  it("says how to configure a provider when none is loaded", async () => {
    const { runtime } = await setup([], { provider: false });
    const outcome = await runtime.run(invoiceFlow, { email }, { runId: "ai-6" });
    expect(outcome.status === "failed" && outcome.error).toContain("@taskwright/llm-ai-sdk");
    expect(new AiProviderMissingError().message).toContain("taskwright.config.json");
  });

  it("records a failed call as model.failed, not counted, and fails the step", async () => {
    const { runtime } = await setup([new Error("503 overloaded")]);
    const outcome = await runtime.run(invoiceFlow, { email }, { runId: "ai-7" });
    expect(outcome.status === "failed" && outcome.error).toContain("503 overloaded");
    const events = await runtime.events("ai-7");
    expect(events.find((e) => e.type === "model.failed")).toMatchObject({
      step: "read-invoice",
      error: "503 overloaded",
    });
    expect((await runtime.eventSummary("ai-7")).model_calls).toBe(0);
  });

  it("masks secret values before they reach the model", async () => {
    const { kernel, runtime, requests } = await setup([
      { object: { data: { number: "INV-7", total: 1, currency: "EUR" }, confidence: 0.9 } },
      { object: { label: "other", confidence: 0.9 } },
    ]);
    kernel.masker.register("hunter2-secret-value");
    await runtime.run(invoiceFlow, { email: `${email} Password: hunter2-secret-value` }, { runId: "ai-8" });
    expect(requests).toHaveLength(2);
    for (const r of requests) expect(JSON.stringify(r)).not.toContain("hunter2-secret-value");
  });

  it("rejects a bad budget and an out-of-range minConfidence", async () => {
    const kernel = new TaskwrightKernel();
    expect(() => createRuntime({ kernel, modelCallBudget: -1 })).toThrow("modelCallBudget");
    const { runtime } = await setup([]);
    const flow = workflow({
      id: "bad.confidence",
      input: z.object({}),
      run: async (ctx) => (await ctx.ai.classify("c", { input: "x", labels: ["a"], minConfidence: 2 })).label,
    });
    const outcome = await runtime.run(flow, {}, { runId: "ai-9" });
    expect(outcome.status === "failed" && outcome.error).toContain("minConfidence must be a number from 0 to 1");
    expect(new AiOutputError("s", ["x"]).message).toContain("does not match");
  });
});
