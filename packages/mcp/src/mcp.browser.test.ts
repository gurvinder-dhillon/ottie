import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { McpStdioClient, createAuthoringMcpServer, serveAuthoringMcp } from "./index.js";

interface WebFixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const fixturePath = resolve(here, "../../../fixtures/web/server.mjs");
const SECRET = "tw-mcp-browser-secret-55aa11";

let fixture: WebFixture;
let dir: string;

beforeAll(async () => {
  const mod = (await import(pathToFileURL(fixturePath).href)) as {
    startWebFixtureServer(): Promise<WebFixture>;
  };
  fixture = await mod.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-mcp-browser-"));
});

afterAll(async () => {
  await fixture?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("@taskwright/mcp stdio integration against web fixture (PH0-T14)", () => {
  it("drives snapshot, try_step (non-journaled), allow-list enforcement, and run through an MCP client in Chromium", async () => {
    const dbPath = join(dir, "journal.db");
    const flowPath = join(dir, "submit.flow.mjs");
    writeFileSync(
      flowPath,
      `export default {
        id: "mcp.web-submit",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx, input) {
          const page = await ctx.web.open(input.url);
          return ctx.step("submit-invoice", async () => {
            await page.locator("id=invoice-number").fill(input.invoice);
            await page.locator("id=invoice-amount").fill("99.50");
            await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
            await page.locator("role=button[name='Submit Invoice']").click();
            return String(await page.locator("id=submission-status").read("text"));
          });
        },
      };\n`,
      "utf8",
    );

    const kernel = new TaskwrightKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    await kernel.registerPlugin(
      definePlugin({
        id: "test-secrets",
        provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
      }),
    );

    const driver = createPlaywrightProvider({
      headless: true,
      secretResolver: kernel.createDriverSecretResolver(),
    });
    await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver } }));

    const server = createAuthoringMcpServer({
      kernel,
      cwd: dir,
      allowedOrigins: [new URL(fixture.url).origin],
    });

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const serving = serveAuthoringMcp(server, clientToServer, serverToClient);
    const client = new McpStdioClient(clientToServer, serverToClient);

    try {
      await client.initialize();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["snapshot", "try_step", "run"]);

      // 1. Disallowed origin is rejected (Threat Model T2).
      const denied = await client.callTool("snapshot", { url: "https://not-allowed.example" });
      expect(denied.isError).toBe(true);
      expect(denied.structuredContent?.["code"]).toBe("TARGET_NOT_ALLOWED");

      // 2. Snapshot the allow-listed web fixture.
      const snap = await client.callTool("snapshot", { url: fixture.url });
      expect(snap.isError).toBeUndefined();
      const targetId = String(snap.structuredContent?.["targetId"]);
      const snapText = String(snap.structuredContent?.["snapshot"]);
      expect(snapText).toContain("UNTRUSTED");
      expect(snapText).toContain("Submit Invoice");

      // 3. Drive try_step against live Chromium (with blind secret injection) and prove zero journal writes.
      const fillInvoice = await client.callTool("try_step", {
        targetId,
        action: "fill",
        selector: "id=invoice-number",
        value: "INV-TRY-1",
      });
      expect(fillInvoice.isError).toBeUndefined();
      expect(fillInvoice.structuredContent).toMatchObject({ ok: true, journaled: false });

      const fillAmount = await client.callTool("try_step", {
        targetId,
        action: "fill",
        selector: "id=invoice-amount",
        value: "123.45",
      });
      expect(fillAmount.isError).toBeUndefined();

      const fillSecret = await client.callTool("try_step", {
        targetId,
        action: "fill",
        selector: "id=api-secret",
        value: { $secret: "PORTAL_API_SECRET" },
      });
      expect(fillSecret.isError).toBeUndefined();
      expect(JSON.stringify(fillSecret)).not.toContain(SECRET);

      const clickSubmit = await client.callTool("try_step", {
        targetId,
        action: "click",
        selector: "role=button[name='Submit Invoice']",
      });
      expect(clickSubmit.isError).toBeUndefined();

      // Confirm try_step never touched the SQLite journal.
      const executor = getExecutor(kernel.services);
      expect(await executor.listRuns()).toEqual([]);

      // 4. Execute the flow via `run` tool and verify durable journaling + model_calls == 0 + zero secret leakage.
      const runRes = await client.callTool("run", {
        flowFile: "submit.flow.mjs",
        input: { url: fixture.url, invoice: "INV-MCP-RUN-1" },
        runId: "mcp-browser-run-1",
      });
      expect(runRes.isError).toBeUndefined();
      expect(runRes.structuredContent).toMatchObject({
        runId: "mcp-browser-run-1",
        outcome: { status: "completed" },
        summary: { model_calls: 0 },
      });
      expect(JSON.stringify(runRes)).not.toContain(SECRET);
      expect(fixture.submissions.some((s) => s.invoiceNumber === "INV-MCP-RUN-1" && s.apiSecret === SECRET)).toBe(true);
    } finally {
      client.close();
      clientToServer.end();
      await serving;
      await kernel.dispose();
    }
  }, 60_000);
});
