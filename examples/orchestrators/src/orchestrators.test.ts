import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { createRuntime, workflow, z } from "@taskwright/sdk";
import { createTaskwrightActivity, createTaskwrightStep, taskwrightNode, taskwrightTool } from "./index.js";

const dirs: string[] = [];
const kernels: TaskwrightKernel[] = [];

afterEach(async () => {
  while (kernels.length > 0) {
    await kernels.pop()?.dispose();
  }
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function createTestRuntime() {
  const dir = mkdtempSync(join(tmpdir(), "tw-orch-unit-"));
  dirs.push(dir);
  const kernel = new TaskwrightKernel();
  kernels.push(kernel);
  await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
  return { kernel, runtime: createRuntime({ kernel, project: "acme-finance", environment: "staging" }) };
}

describe("Orchestrator thin adapters (PH1-T36)", () => {
  it("LangGraph node forwards thread_id as trigger identity and merges state", async () => {
    const { kernel, runtime } = await createTestRuntime();
    const flow = workflow({
      id: "orch.echo",
      version: "1.0.0",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        return ctx.step("confirm", () => ({ confirmation: `Recorded ${input.invoice}` }), { readOnly: true });
      },
    });

    interface GraphState {
      invoice: string;
      confirmation?: string;
    }

    const node = taskwrightNode(flow, {
      runtime,
      mapInput: (s: GraphState) => ({ invoice: s.invoice }),
      mapOutput: (res) => ({ confirmation: res.confirmation }),
    });

    const patch = await node({ invoice: "INV-LG-1" }, { configurable: { thread_id: "thread-42" } });
    expect(patch).toEqual({ confirmation: "Recorded INV-LG-1" });

    const runs = await getExecutor(kernel.services).listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.identity?.trigger).toEqual({ kind: "langgraph", id: "thread-42" });
  });

  it("Google ADK tool forwards sessionId as trigger identity", async () => {
    const { kernel, runtime } = await createTestRuntime();
    const flow = workflow({
      id: "orch.adk-demo",
      version: "1.0.0",
      description: "Submit an invoice via ADK",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        return ctx.step("confirm", () => ({ status: `ok:${input.invoice}` }), { readOnly: true });
      },
    });

    const tool = taskwrightTool(flow, { runtime });
    expect(tool.name).toBe("orch_adk_demo");
    expect(tool.description).toBe("Submit an invoice via ADK");

    const result = await tool.execute({ invoice: "INV-ADK-1" }, { sessionId: "sess-99" });
    expect(result).toEqual({ status: "ok:INV-ADK-1" });

    const runs = await getExecutor(kernel.services).listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.identity?.trigger).toEqual({ kind: "google-adk", id: "sess-99" });
  });

  it("Temporal activity derives deterministic runId so retries resume without repeating side effects", async () => {
    const { kernel, runtime } = await createTestRuntime();
    let sideEffects = 0;
    const flow = workflow({
      id: "orch.temporal-demo",
      version: "1.0.0",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        return ctx.step("submit", () => {
          sideEffects++;
          return { invoice: input.invoice, count: sideEffects };
        });
      },
    });

    const activity = createTaskwrightActivity(flow, {
      runtime,
      getActivityInfo: () => ({
        workflowExecution: { workflowId: "wf-invoice-7" },
        activityId: "act-submit",
        attempt: 1,
      }),
    });

    const first = await activity({ invoice: "INV-TMP-1" });
    // Simulated Temporal retry with the same workflowId + activityId replays from the journal.
    const second = await activity({ invoice: "INV-TMP-1" });

    expect(first).toEqual({ invoice: "INV-TMP-1", count: 1 });
    expect(second).toEqual({ invoice: "INV-TMP-1", count: 1 });
    expect(sideEffects).toBe(1);

    const run = await getExecutor(kernel.services).getRun("temporal-wf-invoice-7-act-submit");
    expect(run?.identity?.trigger).toEqual({ kind: "temporal", id: "wf-invoice-7/act-submit" });
  });

  it("Vercel Workflow SDK step forwards workflowRunId and stepId as trigger identity", async () => {
    const { kernel, runtime } = await createTestRuntime();
    const flow = workflow({
      id: "orch.vercel-demo",
      version: "1.0.0",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        return ctx.step("submit", () => ({ ok: true, invoice: input.invoice }), { readOnly: true });
      },
    });

    const step = createTaskwrightStep(flow, { runtime });
    const res = await step({ invoice: "INV-VCL-1" }, { workflowRunId: "wrun_123", stepId: "step_submit" });
    expect(res).toEqual({ ok: true, invoice: "INV-VCL-1" });

    const run = await getExecutor(kernel.services).getRun("vercel-wrun_123-step_submit");
    expect(run?.identity?.trigger).toEqual({ kind: "vercel-workflow", id: "wrun_123/step_submit" });
  });
});
