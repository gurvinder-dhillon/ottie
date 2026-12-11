import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { getExecutor, journalExecutorPlugin } from "@ottie-ai/journal";
import { definePlugin } from "@ottie-ai/protocol";
import type { ActionRequest, ActionResult, DriverProvider, SnapshotResult, TargetDescriptor } from "@ottie-ai/protocol";
import { createAuthoringMcpServer } from "./index.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const binPath = resolve(here, "../dist/bin.js");

function structured(result: Record<string, unknown>): Record<string, unknown> {
  return (result["structuredContent"] ?? {}) as Record<string, unknown>;
}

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

describe("@ottie-ai/mcp authoring server (PH0-T14)", () => {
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

    const kernel = new OttieKernel();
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

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ottie-mcp-test", version: "0.0.1" });

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      expect(client.getServerVersion()?.name).toBe("@ottie-ai/mcp");

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["snapshot", "try_step", "run", "diagnose_run", "retry_run"]);

      // Threat Model T2: non-allow-listed URL and targetId MUST be rejected.
      const deniedUrl = await client.callTool({ name: "snapshot", arguments: { url: "https://evil.example/secret" } });
      expect(deniedUrl.isError).toBe(true);
      expect(structured(deniedUrl)["code"]).toBe("TARGET_NOT_ALLOWED");

      const deniedTarget = await client.callTool({
        name: "try_step",
        arguments: {
          targetId: blockedTarget.id,
          action: "click",
          selector: "role=button[name='Submit Invoice']",
        },
      });
      expect(deniedTarget.isError).toBe(true);
      expect(structured(deniedTarget)["code"]).toBe("TARGET_NOT_ALLOWED");

      // Snapshot an allow-listed origin (Threat Model T3 untrusted-data framing).
      const snap = await client.callTool({ name: "snapshot", arguments: { url: "http://127.0.0.1:4100/portal" } });
      expect(snap.isError).toBeUndefined();
      const targetId = String(structured(snap)["targetId"]);
      const snapText = String(structured(snap)["snapshot"]);
      expect(snapText).toContain("UNTRUSTED");
      expect(snapText).toContain("Invoice Number");

      // Extract the short ref for Invoice Number (`[ref=eN]`) and fill via try_step.
      const invoiceRefMatch = /textbox "Invoice Number" \[ref=(e\d+)\]/.exec(snapText);
      const invoiceRef = invoiceRefMatch?.[1];
      expect(invoiceRef).toBeTruthy();

      const fillRes = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "fill",
          ref: invoiceRef,
          value: "INV-MCP-1",
        },
      });
      expect(fillRes.isError).toBeUndefined();
      expect(structured(fillRes)).toMatchObject({ ok: true, journaled: false });

      // Click by selector via try_step, then read status.
      const clickRes = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "click",
          selector: "role=button[name='Submit Invoice']",
        },
      });
      expect(clickRes.isError).toBeUndefined();

      const readRes = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "read",
          selector: "id=status",
          property: "value",
        },
      });
      expect(structured(readRes)["value"]).toBe("Submitted INV-MCP-1");

      // CRITICAL acceptance check: try_step MUST NOT journal anything.
      const executor = getExecutor(kernel.services);
      expect(await executor.listRuns()).toEqual([]);

      // `run` executes a workflow file through the durable runtime and journals it with model_calls == 0.
      const runRes = await client.callTool({
        name: "run",
        arguments: {
          flowFile: "sample.flow.mjs",
          input: { who: "MCP" },
          runId: "mcp-run-1",
        },
      });
      expect(runRes.isError).toBeUndefined();
      expect(structured(runRes)).toMatchObject({
        runId: "mcp-run-1",
        outcome: { status: "completed", result: { hello: "MCP" } },
        summary: { model_calls: 0 },
      });

      const runsAfter = await executor.listRuns();
      expect(runsAfter).toHaveLength(1);
      expect(runsAfter[0]?.runId).toBe("mcp-run-1");
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
    }
  });

  it("supports desktop targets with skeleton + rootRef drill, T2 app allow-list, and non-journaled try_step (PH0-T15)", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "journal.db");
    let invoiceValue = "";
    let statusText = "Ready";
    const desktopTargets = new Map<string, TargetDescriptor>();
    const closedApps: string[] = [];

    const desktopDriver: DriverProvider & {
      launchApp(app: string): Promise<TargetDescriptor>;
      closeApp(targetId: string): Promise<void>;
    } = {
      id: "provider-agent-desktop",
      capabilities: {
        backgroundActions: true,
        skeletonDrill: true,
        nativeQueryPushdown: false,
        screenshots: true,
      },
      canHandle: (t) => (t.kind === "desktop" ? 100 : 0),
      async listTargets() {
        return [...desktopTargets.values()];
      },
      async launchApp(app: string) {
        const target: TargetDescriptor = { id: "desktop-1", kind: "desktop", appName: app, os: "macos" };
        desktopTargets.set(target.id, target);
        return target;
      },
      async closeApp(targetId: string) {
        desktopTargets.delete(targetId);
        closedApps.push(targetId);
      },
      async snapshot(): Promise<SnapshotResult> {
        return {
          snapshotId: "desk-snap-1",
          root: {
            ref: "@g0:root",
            role: "window",
            name: "Ottie macOS Fixture",
            states: { enabled: true, visible: true, focused: true },
            hasChildren: true,
            children: [
              {
                ref: "@g0:form-group",
                role: "dialog",
                name: "Invoice Form",
                states: { enabled: true, visible: true, focused: false },
                hasChildren: true,
                children: [
                  {
                    ref: "@g0:form-inner",
                    role: "toolbar",
                    name: "Fields",
                    states: { enabled: true, visible: true, focused: false },
                    hasChildren: true,
                    children: [
                      {
                        ref: "@g0:invoice",
                        role: "textbox",
                        name: "Invoice Number",
                        value: invoiceValue,
                        states: { enabled: true, visible: true, focused: false },
                        hasChildren: false,
                        nativeAttrs: { nativeRef: "@s1:e1" },
                      },
                      {
                        ref: "@g0:submit",
                        role: "button",
                        name: "Submit Invoice",
                        states: { enabled: true, visible: true, focused: false },
                        hasChildren: false,
                        nativeAttrs: { nativeRef: "@s1:e2" },
                      },
                      {
                        ref: "@g0:status",
                        role: "text",
                        name: "Submission Status",
                        value: statusText,
                        states: { enabled: true, visible: true, focused: false },
                        hasChildren: false,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        };
      },
      async perform(_targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
        if (action.kind === "fill" && ref === "@g0:invoice" && typeof action.value === "string") {
          invoiceValue = action.value;
          return { ok: true, durationMs: 4 };
        }
        if (action.kind === "click" && ref === "@g0:submit") {
          statusText = `Submitted: ${invoiceValue}`;
          return { ok: true, durationMs: 5 };
        }
        if (action.kind === "read" && ref === "@g0:invoice") {
          return { ok: true, value: invoiceValue, durationMs: 2 };
        }
        return {
          ok: false,
          error: { code: "ELEMENT_NOT_ACTIONABLE", message: `Unsupported ${action.kind}`, retryable: false },
          durationMs: 1,
        };
      },
    };

    const kernel = new OttieKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    await kernel.registerPlugin(definePlugin({ id: "provider-agent-desktop", provides: { driver: desktopDriver } }));

    const server = createAuthoringMcpServer({
      kernel,
      cwd: dir,
      allowedApps: ["dev.taskwright.fixture.macos", "TaskwrightFixture"],
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ottie-mcp-test", version: "0.0.1" });

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      // Threat Model T2: disallowed desktop app is rejected.
      const deniedApp = await client.callTool({ name: "snapshot", arguments: { app: "Calculator" } });
      expect(deniedApp.isError).toBe(true);
      expect(structured(deniedApp)["code"]).toBe("TARGET_NOT_ALLOWED");

      // 1. Skeleton snapshot of the large tree truncates deep children with a drill hint.
      const skeleton = await client.callTool({
        name: "snapshot",
        arguments: {
          app: "dev.taskwright.fixture.macos",
          appName: "TaskwrightFixture",
          skeleton: true,
        },
      });
      expect(skeleton.isError).toBeUndefined();
      const targetId = String(structured(skeleton)["targetId"]);
      const skeletonText = String(structured(skeleton)["snapshot"]);
      expect(skeletonText).toContain("drill rootRef=");
      expect(skeletonText).not.toContain("Invoice Number");

      const drillMatch = /drill rootRef=(e\d+)/.exec(skeletonText);
      expect(drillMatch?.[1]).toBeTruthy();

      // 2. Drill into the truncated container using its short rootRef.
      const drilled = await client.callTool({
        name: "snapshot",
        arguments: {
          targetId,
          rootRef: drillMatch?.[1],
        },
      });
      expect(drilled.isError).toBeUndefined();
      const drilledText = String(structured(drilled)["snapshot"]);
      expect(drilledText).toContain('textbox "Invoice Number"');
      expect(drilledText).toContain('button "Submit Invoice"');

      // 3. Drive fill + click + read via try_step (must not journal).
      const invRef = /textbox "Invoice Number" \[ref=(e\d+)\]/.exec(drilledText)?.[1];
      const subRef = /button "Submit Invoice" \[ref=(e\d+)\]/.exec(drilledText)?.[1];
      expect(invRef).toBeTruthy();
      expect(subRef).toBeTruthy();

      expect(
        (
          await client.callTool({
            name: "try_step",
            arguments: { targetId, action: "fill", ref: invRef, value: "INV-DESK-9" },
          })
        ).isError,
      ).toBeUndefined();
      expect(
        (await client.callTool({ name: "try_step", arguments: { targetId, action: "click", ref: subRef } })).isError,
      ).toBeUndefined();
      const readRes = await client.callTool({
        name: "try_step",
        arguments: { targetId, action: "read", ref: invRef, property: "value" },
      });
      expect(structured(readRes)["value"]).toBe("INV-DESK-9");

      expect(await getExecutor(kernel.services).listRuns()).toEqual([]);
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
    }

    // Safety rule (AGENTS.md §7): desktop app launched by MCP is closed on dispose.
    expect(closedApps).toEqual(["desktop-1"]);
  });

  it("serves real stdio via StdioServerTransport and StdioClientTransport (PH1-T31)", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "journal.db");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "--cwd", dir, "--db", dbPath, "--allow-origin", "http://127.0.0.1:4100"],
      stderr: "pipe",
    });
    const client = new Client({ name: "ottie-mcp-stdio-test", version: "0.0.1" });

    try {
      await client.connect(transport);
      expect(client.getServerVersion()?.name).toBe("@ottie-ai/mcp");

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["snapshot", "try_step", "run", "diagnose_run", "retry_run"]);

      const denied = await client.callTool({
        name: "snapshot",
        arguments: { url: "https://disallowed.example" },
      });
      expect(denied.isError).toBe(true);
      expect(structured(denied)["code"]).toBe("TARGET_NOT_ALLOWED");
    } finally {
      await client.close();
    }
  });

  it("also allows what the project's ottie.config.json lists under authoring, the list `ottie snapshot` uses (#225)", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "ottie.config.json"),
      JSON.stringify({ plugins: [], authoring: { allowOrigins: ["http://127.0.0.1:9"] } }),
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "--cwd", dir, "--db", join(dir, "journal.db"), "--allow-origin", "http://127.0.0.1:4100"],
      stderr: "pipe",
    });
    const client = new Client({ name: "ottie-mcp-config-test", version: "0.0.1" });
    try {
      await client.connect(transport);
      // On the config's list: it passes the allow-list, and fails only because this project loads no web driver.
      const listed = await client.callTool({ name: "snapshot", arguments: { url: "http://127.0.0.1:9/" } });
      expect(structured(listed)["code"]).toBeUndefined();
      expect(String(structured(listed)["error"])).toMatch(/Web driver "playwright" with openPage\(\) is not loaded/);
      const denied = await client.callTool({ name: "snapshot", arguments: { url: "https://disallowed.example" } });
      expect(structured(denied)["code"]).toBe("TARGET_NOT_ALLOWED");
    } finally {
      await client.close();
    }
  });
});
