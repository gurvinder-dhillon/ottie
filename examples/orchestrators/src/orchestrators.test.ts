import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FunctionTool,
  InMemorySessionService,
  InvocationContext,
  LlmAgent,
  PluginManager,
  ToolContext,
} from "@google/adk";
import { Annotation, END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import { getStepMetadata, getWorkflowMetadata } from "@workflow/core";
import { createWorld, setWorld, start, workflowEntrypoint } from "@workflow/core/runtime";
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
  return { dir, kernel, runtime: createRuntime({ kernel, project: "acme-finance", environment: "staging" }) };
}

describe("Orchestrator thin adapters (PH1-T36)", () => {
  it("LangGraph node runs inside a real @langchain/langgraph StateGraph and forwards thread_id", async () => {
    const { kernel, runtime } = await createTestRuntime();
    const flow = workflow({
      id: "orch.echo",
      version: "1.0.0",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        return ctx.step("confirm", () => ({ confirmation: `Recorded ${input.invoice}` }), { readOnly: true });
      },
    });

    const InvoiceState = Annotation.Root({
      invoice: Annotation<string>(),
      confirmation: Annotation<string>(),
    });

    const graph = new StateGraph(InvoiceState)
      .addNode(
        "submit_invoice",
        taskwrightNode(flow, {
          runtime,
          mapInput: (s: typeof InvoiceState.State) => ({ invoice: s.invoice }),
          mapOutput: (res) => ({ confirmation: res.confirmation }),
        }),
      )
      .addEdge(START, "submit_invoice")
      .addEdge("submit_invoice", END)
      .compile({ checkpointer: new MemorySaver() });

    const finalState = await graph.invoke(
      { invoice: "INV-LG-1", confirmation: "" },
      { configurable: { thread_id: "thread-42" } },
    );
    expect(finalState).toEqual({ invoice: "INV-LG-1", confirmation: "Recorded INV-LG-1" });

    const runs = await getExecutor(kernel.services).listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.identity?.trigger).toEqual({ kind: "langgraph", id: "thread-42" });
  });

  it("Google ADK tool runs inside a real @google/adk FunctionTool and forwards session id", async () => {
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

    const adapter = taskwrightTool(flow, { runtime });
    const adkTool = new FunctionTool({
      name: adapter.name,
      description: adapter.description,
      execute: (input, toolContext) => adapter.execute(input as unknown as { invoice: string }, toolContext),
    });
    expect(adkTool.name).toBe("orch_adk_demo");
    expect(adkTool.description).toBe("Submit an invoice via ADK");

    const sessionService = new InMemorySessionService();
    const session = await sessionService.createSession({
      appName: "taskwright-test",
      userId: "user-1",
      sessionId: "sess-99",
    });
    const invocationContext = new InvocationContext({
      invocationId: "inv-1",
      session,
      sessionService,
      pluginManager: new PluginManager(),
      agent: new LlmAgent({ name: "finance_agent", model: "gemini-2.5-flash", tools: [adkTool] }),
    });
    const toolContext = new ToolContext({ invocationContext });

    const result = await adkTool.runAsync({ args: { invoice: "INV-ADK-1" }, toolContext });
    expect(result).toEqual({ status: "ok:INV-ADK-1" });

    const runs = await getExecutor(kernel.services).listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.identity?.trigger).toEqual({ kind: "google-adk", id: "sess-99" });
  });

  it("Temporal activity includes workflowExecution.runId so retries resume safely while re-runs execute fresh", async () => {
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

    let currentExecutionRunId = "exec-run-1";
    const activity = createTaskwrightActivity(flow, {
      runtime,
      getActivityInfo: () => ({
        workflowExecution: { workflowId: "wf-invoice-7", runId: currentExecutionRunId },
        activityId: "act-submit",
        attempt: 1,
      }),
    });

    const first = await activity({ invoice: "INV-TMP-1" });
    // Retry of the SAME workflow execution replays from the journal without repeating side effects.
    const retry = await activity({ invoice: "INV-TMP-1" });
    expect(first).toEqual({ invoice: "INV-TMP-1", count: 1 });
    expect(retry).toEqual({ invoice: "INV-TMP-1", count: 1 });
    expect(sideEffects).toBe(1);

    // Re-running the same workflowId with a NEW workflowExecution.runId must execute fresh, not replay!
    currentExecutionRunId = "exec-run-2";
    const rerun = await activity({ invoice: "INV-TMP-1" });
    expect(rerun).toEqual({ invoice: "INV-TMP-1", count: 2 });
    expect(sideEffects).toBe(2);

    const run1 = await getExecutor(kernel.services).getRun("temporal-wf-invoice-7-exec-run-1-act-submit");
    const run2 = await getExecutor(kernel.services).getRun("temporal-wf-invoice-7-exec-run-2-act-submit");
    expect(run1?.identity?.trigger).toEqual({ kind: "temporal", id: "wf-invoice-7/exec-run-1/act-submit" });
    expect(run2?.identity?.trigger).toEqual({ kind: "temporal", id: "wf-invoice-7/exec-run-2/act-submit" });
  });

  it("Vercel Workflow SDK step runs inside real @workflow/core runtime and records workflowRunId/stepId", async () => {
    const { dir, kernel, runtime } = await createTestRuntime();
    const flow = workflow({
      id: "orch.vercel-demo",
      version: "1.0.0",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        return ctx.step("submit", () => ({ ok: true, invoice: input.invoice }), { readOnly: true });
      },
    });

    const runStep = createTaskwrightStep(flow, { runtime });
    const stepKey = "step//invoice.ts//submitInvoiceStep";
    const registeredStepsSym = Symbol.for("@workflow/core//registeredSteps");
    const registry = (
      (globalThis as Record<symbol, Map<string, unknown> | undefined>)[registeredStepsSym] ??
      new Map<string, unknown>()
    );
    (globalThis as Record<symbol, Map<string, unknown>>)[registeredStepsSym] = registry;

    const stepFn = Object.assign(
      async (input: { invoice: string }) => {
        const wf = getWorkflowMetadata();
        const step = getStepMetadata();
        return runStep(input, { workflowRunId: wf.workflowRunId, stepId: step.stepId });
      },
      { stepId: stepKey },
    );
    registry.set(stepKey, stepFn);

    const workflowCode = `
      globalThis.__private_workflows = globalThis.__private_workflows || new Map();
      globalThis.__private_workflows.set("workflow//invoice.ts//invoiceWorkflow", async function invoiceWorkflow(input) {
        const submit = globalThis[Symbol.for("WORKFLOW_USE_STEP")]("${stepKey}");
        return await submit(input);
      });
    `;

    const handler = workflowEntrypoint(workflowCode);
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const webReq = new Request(`http://127.0.0.1${req.url ?? "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      });
      const webRes = await handler(webReq);
      res.writeHead(webRes.status, Object.fromEntries(webRes.headers));
      res.end(Buffer.from(await webRes.arrayBuffer()));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const prevBaseUrl = process.env["WORKFLOW_LOCAL_BASE_URL"];
    const prevDataDir = process.env["WORKFLOW_LOCAL_DATA_DIR"];
    process.env["WORKFLOW_LOCAL_BASE_URL"] = `http://127.0.0.1:${port}`;
    process.env["WORKFLOW_LOCAL_DATA_DIR"] = join(dir, "workflow-world");

    try {
      const world = await createWorld();
      setWorld(world);
      const wfRun = await start({ workflowId: "workflow//invoice.ts//invoiceWorkflow" }, [{ invoice: "INV-VCL-1" }]);
      const res = await wfRun.returnValue;
      expect(res).toEqual({ ok: true, invoice: "INV-VCL-1" });

      const runs = await getExecutor(kernel.services).listRuns();
      expect(runs).toHaveLength(1);
      expect(runs[0]?.identity?.trigger.kind).toBe("vercel-workflow");
      expect(runs[0]?.identity?.trigger.id).toMatch(new RegExp(`^${wfRun.runId}/step_`));
    } finally {
      registry.delete(stepKey);
      if (prevBaseUrl === undefined) delete process.env["WORKFLOW_LOCAL_BASE_URL"];
      else process.env["WORKFLOW_LOCAL_BASE_URL"] = prevBaseUrl;
      if (prevDataDir === undefined) delete process.env["WORKFLOW_LOCAL_DATA_DIR"];
      else process.env["WORKFLOW_LOCAL_DATA_DIR"] = prevDataDir;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
