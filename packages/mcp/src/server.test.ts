import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { definePlugin } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SnapshotResult,
  TargetDescriptor,
} from "@taskwright/protocol";
import { McpStdioClient, createAuthoringMcpServer, serveAuthoringMcp } from "./index.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-mcp-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeWebDriver(): DriverProvider & {
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate(targetId: string, url: string): Promise<void>;
  closedIds: string[];
} {
  let invoice = "";
  let status = "Ready";
  const targets = new Map<string, TargetDescriptor>();
  let counter = 0;
  const closedIds: string[] = [];

  return {
    id: "playwright",
    closedIds,
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: false,
    },
    canHandle: (t) => (t.kind === "web" ? 100 : 0),
    async listTargets() {
      return [...targets.values()];
    },
    async openPage(url = "http://127.0.0.1:4100") {
      const target: TargetDescriptor = { id: `web-${++counter}`, kind: "web", url };
      targets.set(target.id, target);
      return target;
    },
    async closePage(targetId: string) {
      targets.delete(targetId);
      closedIds.push(targetId);
    },
    async navigate(targetId: string, url: string) {
      const cur = targets.get(targetId);
      if (cur) targets.set(targetId, { ...cur, url });
    },
    async snapshot(targetId: string): Promise<SnapshotResult> {
      if (!targets.has(targetId)) throw new Error(`Unknown target ${targetId}`);
      return {
        snapshotId: "snap-1",
        root: {
          ref: "@s1:root",
          role: "window",
          name: "Invoice Portal",
          states: { enabled: true, visible: true, focused: true },
          hasChildren: true,
          children: [
            {
              ref: "@s1:invoice",
              role: "textbox",
              name: "Invoice Number",
              automationId: "invoice-number",
              value: invoice,
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
            {
              ref: "@s1:submit",
              role: "button",
              name: "Submit Invoice",
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
            {
              ref: "@s1:status",
              role: "text",
              name: "Status",
              automationId: "status",
              value: status,
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
          ],
        },
      };
    },
    async perform(_targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
      if (action.kind === "fill" && ref === "@s1:invoice" && typeof action.value === "string") {
        invoice = action.value;
        return { ok: true, durationMs: 2 };
      }
      if (action.kind === "click" && ref === "@s1:submit") {
        status = `Submitted ${invoice}`;
        return { ok: true, durationMs: 3 };
      }
      if (action.kind === "read" && ref === "@s1:status") {
        return { ok: true, value: status, durationMs: 1 };
      }
      return {
        ok: false,
        error: { code: "ELEMENT_NOT_ACTIONABLE", message: `Unsupported ${action.kind} on ${ref}`, retryable: false },
        durationMs: 1,
      };
    },
  };
}

describe("@taskwright/mcp authoring server (PH0-T14)", () => {
  it("exposes snapshot, try_step, and run over stdio MCP; enforces T2 allow-list and never journals try_step", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "journal.db");
    const flowPath = join(dir, "sample.flow.mjs");
    writeFileSync(
      flowPath,
      `export default {
        id: "mcp.sample",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx, input) {
          return ctx.step("greet", () => ({ hello: input.who ?? "world" }), { readOnly: true });
        },
      };\n`,
      "utf8",
    );

    const kernel = new TaskwrightKernel();
    const driver = createFakeWebDriver();
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    await kernel.registerPlugin(definePlugin({ id: "playwright", provides: { driver } }));

    // Add a non-allow-listed target to prove T2 blocks it.
    const blockedTarget = await driver.openPage("https://evil.example/admin");

    const server = createAuthoringMcpServer({
      kernel,
      cwd: dir,
      allowedOrigins: ["http://127.0.0.1:4100"],
    });

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const serving = serveAuthoringMcp(server, clientToServer, serverToClient);
    const client = new McpStdioClient(clientToServer, serverToClient);

    try {
      const init = await client.initialize();
      expect(init.serverInfo.name).toBe("@taskwright/mcp");

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["snapshot", "try_step", "run"]);

      // Threat Model T2: non-allow-listed URL and targetId MUST be rejected.
      const deniedUrl = await client.callTool("snapshot", { url: "https://evil.example/secret" });
      expect(deniedUrl.isError).toBe(true);
      expect(deniedUrl.structuredContent?.["code"]).toBe("TARGET_NOT_ALLOWED");

      const deniedTarget = await client.callTool("try_step", {
        targetId: blockedTarget.id,
        action: "click",
        selector: "role=button[name='Submit Invoice']",
      });
      expect(deniedTarget.isError).toBe(true);
      expect(deniedTarget.structuredContent?.["code"]).toBe("TARGET_NOT_ALLOWED");

      // Snapshot an allow-listed origin (Threat Model T3 untrusted-data framing).
      const snap = await client.callTool("snapshot", { url: "http://127.0.0.1:4100/portal" });
      expect(snap.isError).toBeUndefined();
      const targetId = String(snap.structuredContent?.["targetId"]);
      const snapText = String(snap.structuredContent?.["snapshot"]);
      expect(snapText).toContain("UNTRUSTED");
      expect(snapText).toContain("Invoice Number");

      // Extract the short ref for Invoice Number (`[ref=eN]`) and fill via try_step.
      const invoiceRefMatch = /textbox "Invoice Number" \[ref=(e\d+)\]/.exec(snapText);
      const invoiceRef = invoiceRefMatch?.[1];
      expect(invoiceRef).toBeTruthy();

      const fillRes = await client.callTool("try_step", {
        targetId,
        action: "fill",
        ref: invoiceRef,
        value: "INV-MCP-1",
      });
      expect(fillRes.isError).toBeUndefined();
      expect(fillRes.structuredContent).toMatchObject({ ok: true, journaled: false });

      // Click by selector via try_step, then read status.
      const clickRes = await client.callTool("try_step", {
        targetId,
        action: "click",
        selector: "role=button[name='Submit Invoice']",
      });
      expect(clickRes.isError).toBeUndefined();

      const readRes = await client.callTool("try_step", {
        targetId,
        action: "read",
        selector: "id=status",
        property: "value",
      });
      expect(readRes.structuredContent?.["value"]).toBe("Submitted INV-MCP-1");

      // CRITICAL acceptance check: try_step MUST NOT journal anything.
      const executor = getExecutor(kernel.services);
      expect(await executor.listRuns()).toEqual([]);

      // `run` executes a workflow file through the durable runtime and journals it with model_calls == 0.
      const runRes = await client.callTool("run", {
        flowFile: "sample.flow.mjs",
        input: { who: "MCP" },
        runId: "mcp-run-1",
      });
      expect(runRes.isError).toBeUndefined();
      expect(runRes.structuredContent).toMatchObject({
        runId: "mcp-run-1",
        outcome: { status: "completed", result: { hello: "MCP" } },
        summary: { model_calls: 0 },
      });

      const runsAfter = await executor.listRuns();
      expect(runsAfter).toHaveLength(1);
      expect(runsAfter[0]?.runId).toBe("mcp-run-1");
    } finally {
      client.close();
      clientToServer.end();
      await serving;
      await kernel.dispose();
    }
  });
});
