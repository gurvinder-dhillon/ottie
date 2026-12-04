import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { createPlugin as createPlaywrightPlugin } from "@taskwright/provider-playwright";
import { createPlugin as createEnvSecretsPlugin } from "@taskwright/secrets-env";
import { createRuntime } from "@taskwright/sdk";
import {
  createTaskwrightActivity,
  createTaskwrightStep,
  submitInvoiceFlow,
  submitInvoiceLibrary,
  taskwrightNode,
  taskwrightTool,
} from "./index.js";

interface WebFixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixturePath = resolve(repoRoot, "fixtures/web/server.mjs");
const libraryScriptPath = resolve(repoRoot, "packages/sdk-ts/examples/submit-invoice.mjs");
const airflowScriptPath = resolve(here, "airflow_task.py");
const SECRET = "tw-orch-browser-secret-99xx11";

let fixture: WebFixture;
let dir: string;
let kernel: TaskwrightKernel;

beforeAll(async () => {
  const mod = (await import(pathToFileURL(fixturePath).href)) as {
    startWebFixtureServer(): Promise<WebFixture>;
  };
  fixture = await mod.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-orch-browser-"));

  kernel = new TaskwrightKernel();
  await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
  await kernel.registerPlugin(
    createEnvSecretsPlugin({
      secretResolver: kernel.createDriverSecretResolver(),
      options: { env: { PORTAL_API_SECRET: SECRET } },
    }),
  );
  await kernel.registerPlugin(
    createPlaywrightPlugin({
      secretResolver: kernel.createDriverSecretResolver(),
      options: { headless: true },
    }),
  );
}, 60_000);

afterAll(async () => {
  await kernel?.dispose();
  await fixture?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("Orchestrator examples in Chromium against web fixture (PH1-T36)", () => {
  it("runs LangGraph, Google ADK, Temporal (with retry), Vercel Workflow SDK, library mode, and Airflow Python task end to end", async () => {
    const runtime = createRuntime({ kernel, project: "acme-finance", environment: "staging" });
    const executor = getExecutor(kernel.services);

    // 1. LangGraph node
    interface State {
      invoice: string;
      amount: number;
      confirmation?: string;
    }
    const lgNode = taskwrightNode(submitInvoiceFlow, {
      runtime,
      mapInput: (s: State) => ({ portal: fixture.url, invoice: s.invoice, amount: s.amount }),
      mapOutput: (res) => ({ confirmation: res.confirmation }),
    });
    const lgPatch = await lgNode(
      { invoice: "INV-LG-WEB", amount: 110 },
      { configurable: { thread_id: "lg-thread-1" } },
    );
    expect(lgPatch.confirmation).toContain("INV-LG-WEB");

    // 2. Google ADK FunctionTool
    const adkTool = taskwrightTool(submitInvoiceFlow, { runtime });
    const adkRes = await adkTool.execute(
      { portal: fixture.url, invoice: "INV-ADK-WEB", amount: 220 },
      { sessionId: "adk-session-1" },
    );
    expect(adkRes.confirmation).toContain("INV-ADK-WEB");

    // 3. Temporal activity + simulated retry (same workflowId + runId + activityId => zero duplicate submission!)
    const temporalActivity = createTaskwrightActivity(submitInvoiceFlow, {
      runtime,
      getActivityInfo: () => ({
        workflowExecution: { workflowId: "wf-tmp-1", runId: "exec-web-1" },
        activityId: "act-1",
      }),
    });
    const tmpFirst = await temporalActivity({ portal: fixture.url, invoice: "INV-TMP-WEB", amount: 330 });
    const tmpRetry = await temporalActivity({ portal: fixture.url, invoice: "INV-TMP-WEB", amount: 330 });
    expect(tmpFirst.confirmation).toContain("INV-TMP-WEB");
    expect(tmpRetry).toEqual(tmpFirst);
    expect(fixture.submissions.filter((s) => s.invoiceNumber === "INV-TMP-WEB")).toHaveLength(1);

    // 4. Vercel Workflow SDK step
    const vercelStep = createTaskwrightStep(submitInvoiceFlow, { runtime });
    const vclRes = await vercelStep(
      { portal: fixture.url, invoice: "INV-VCL-WEB", amount: 440 },
      { workflowRunId: "wrun_web_1", stepId: "step_invoice" },
    );
    expect(vclRes.confirmation).toContain("INV-VCL-WEB");

    // 5. Library mode directly (also used inside orchestrators that own retries)
    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;
    try {
      const libRes = await submitInvoiceLibrary({ portal: fixture.url, invoice: "INV-LIB-WEB", amount: 550 });
      expect(libRes.confirmation).toContain("INV-LIB-WEB");
    } finally {
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }

    // 6. Apache Airflow Python task subprocess (secret in env only, XCom JSON stdout)
    const pythonCmd = process.platform === "win32" ? "python" : "python3";
    const { stdout: rawAirflowStdout } = await execFileAsync(
      pythonCmd,
      [airflowScriptPath, libraryScriptPath, fixture.url, "INV-AF-WEB", "660"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PORTAL_API_SECRET: SECRET,
          AIRFLOW_CTX_DAG_ID: "finance_invoices",
          AIRFLOW_CTX_DAG_RUN_ID: "scheduled__2026_12_03",
          AIRFLOW_CTX_TASK_ID: "submit_invoice",
        },
      },
    );
    const airflowStdout = rawAirflowStdout.trim();
    expect(airflowStdout).not.toContain(SECRET);
    const airflowXcom = JSON.parse(airflowStdout) as {
      trigger: { kind: string; id: string };
      invoice: string;
      confirmation: string;
    };
    expect(airflowXcom.trigger).toEqual({
      kind: "airflow",
      id: "finance_invoices/scheduled__2026_12_03/submit_invoice",
    });
    expect(airflowXcom.confirmation).toContain("INV-AF-WEB");

    // Verify all 6 submissions reached the portal with the real secret and all 4 durable runs recorded their trigger.
    for (const inv of ["INV-LG-WEB", "INV-ADK-WEB", "INV-TMP-WEB", "INV-VCL-WEB", "INV-LIB-WEB", "INV-AF-WEB"]) {
      expect(fixture.submissions.some((s) => s.invoiceNumber === inv && s.apiSecret === SECRET)).toBe(true);
    }
    const triggers = (await executor.listRuns()).map((r) => r.identity?.trigger);
    expect(triggers).toEqual(
      expect.arrayContaining([
        { kind: "langgraph", id: "lg-thread-1" },
        { kind: "google-adk", id: "adk-session-1" },
        { kind: "temporal", id: "wf-tmp-1/exec-web-1/act-1" },
        { kind: "vercel-workflow", id: "wrun_web_1/step_invoice" },
      ]),
    );
  }, 90_000);
});
