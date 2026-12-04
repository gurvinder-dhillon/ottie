import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeFlow, traceDirFor } from "@taskwright/cli";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { createAuthoringMcpServer } from "./index.js";

function structured(result: Record<string, unknown>): Record<string, unknown> {
  return (result["structuredContent"] ?? {}) as Record<string, unknown>;
}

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

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "taskwright-mcp-browser-test", version: "0.0.1" });

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["snapshot", "try_step", "run", "diagnose_run", "retry_run"]);

      // 1. Disallowed origin is rejected (Threat Model T2).
      const denied = await client.callTool({ name: "snapshot", arguments: { url: "https://not-allowed.example" } });
      expect(denied.isError).toBe(true);
      expect(structured(denied)["code"]).toBe("TARGET_NOT_ALLOWED");

      // 2. Snapshot the allow-listed web fixture.
      const snap = await client.callTool({ name: "snapshot", arguments: { url: fixture.url } });
      expect(snap.isError).toBeUndefined();
      const targetId = String(structured(snap)["targetId"]);
      const snapText = String(structured(snap)["snapshot"]);
      expect(snapText).toContain("UNTRUSTED");
      expect(snapText).toContain("Submit Invoice");

      // 3. Drive try_step against live Chromium (with blind secret injection) and prove zero journal writes.
      const fillInvoice = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "fill",
          selector: "id=invoice-number",
          value: "INV-TRY-1",
        },
      });
      expect(fillInvoice.isError).toBeUndefined();
      expect(structured(fillInvoice)).toMatchObject({ ok: true, journaled: false });

      const fillAmount = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "fill",
          selector: "id=invoice-amount",
          value: "123.45",
        },
      });
      expect(fillAmount.isError).toBeUndefined();

      const fillSecret = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "fill",
          selector: "id=api-secret",
          value: { $secret: "PORTAL_API_SECRET" },
        },
      });
      expect(fillSecret.isError).toBeUndefined();
      expect(JSON.stringify(fillSecret)).not.toContain(SECRET);

      const clickSubmit = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "click",
          selector: "role=button[name='Submit Invoice']",
        },
      });
      expect(clickSubmit.isError).toBeUndefined();

      // Confirm try_step never touched the SQLite journal.
      const executor = getExecutor(kernel.services);
      expect(await executor.listRuns()).toEqual([]);

      // 4. Execute the flow via `run` tool and verify durable journaling + model_calls == 0 + zero secret leakage.
      const runRes = await client.callTool({
        name: "run",
        arguments: {
          flowFile: "submit.flow.mjs",
          input: { url: fixture.url, invoice: "INV-MCP-RUN-1" },
          runId: "mcp-browser-run-1",
        },
      });
      expect(runRes.isError).toBeUndefined();
      expect(structured(runRes)).toMatchObject({
        runId: "mcp-browser-run-1",
        outcome: { status: "completed" },
        summary: { model_calls: 0 },
      });
      expect(JSON.stringify(runRes)).not.toContain(SECRET);
      expect(fixture.submissions.some((s) => s.invoiceNumber === "INV-MCP-RUN-1" && s.apiSecret === SECRET)).toBe(true);
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
    }
  }, 60_000);

  it("diagnoses a failed run on a mutated web fixture, patches the selector, and completes via retry_run (PH1-T39)", async () => {
    const repairDir = mkdtempSync(join(tmpdir(), "tw-mcp-repair-web-"));
    mkdirSync(join(repairDir, ".taskwright"), { recursive: true });
    const dbPath = join(repairDir, ".taskwright", "journal.db");
    const flowPath = join(repairDir, "mutated.flow.mjs");
    writeFileSync(
      join(repairDir, "taskwright.config.json"),
      JSON.stringify({
        name: "mcp-repair-web",
        plugins: ["@taskwright/secrets-env", "@taskwright/provider-playwright"],
      }),
    );
    writeFileSync(
      flowPath,
      `export default {
        id: "mcp.repair-invoice",
        input: { safeParse: (v) => ({ success: true, data: v }) },
        async run(ctx, input) {
          const page = await ctx.web.open(input.url);
          const prepared = await ctx.step("prepare", () => input.invoice, { readOnly: true });
          return ctx.step("submit-invoice", async () => {
            await page.locator("id=invoice-number").fill(prepared, { timeoutMs: 1500 });
            await page.locator("role=textbox[name='Amount']").fill("55.00");
            await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
            await page.locator("role=button[name='Submit Invoice']").click();
            await page.locator("id=submission-status").waitFor({ hasText: prepared });
            return page.locator("id=submission-status").textContent();
          }, { idempotencyKey: "mcp-repair-submit" });
        },
      };\n`,
    );

    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;

    const kernel = new TaskwrightKernel();
    const secretsPlugin = definePlugin({
      id: "mcp-repair-secrets",
      provides: {
        services: [
          defineService("secrets", "1.0.0", {
            resolve: async (name: string) => {
              if (name === "PORTAL_API_SECRET") return SECRET;
              throw new Error(`Missing secret ${name}`);
            },
          }),
        ],
      },
    });
    const secretResolver = kernel.createDriverSecretResolver();
    const playwrightPlugin = definePlugin({
      id: "mcp-repair-playwright",
      provides: { driver: createPlaywrightProvider({ headless: true, secretResolver }) },
    });
    await kernel.registerPlugin(secretsPlugin);
    await kernel.registerPlugin(playwrightPlugin);
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));

    const server = createAuthoringMcpServer({
      kernel,
      cwd: repairDir,
      dbPath,
      allowedOrigins: [new URL(fixture.url).origin],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "mcp-repair-browser-client", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Record the lockfile on the original page, then run against the mutated page (?variant=renamed-id) with --trace.
      const recorded = await executeFlow({
        cwd: repairDir,
        flowFile: "mutated.flow.mjs",
        input: { url: fixture.url, invoice: "INV-REC-1" },
        runId: "rec-1",
        dbPath,
        updateLockfile: true,
      });
      expect(recorded.outcome.status).toBe("completed");

      const failed = await executeFlow({
        cwd: repairDir,
        flowFile: "mutated.flow.mjs",
        input: { url: `${fixture.url}?variant=renamed-id`, invoice: "INV-REPAIR-1" },
        runId: "repair-web-1",
        dbPath,
        traceDir: traceDirFor(repairDir, dbPath),
      });
      expect(failed.outcome.status).toBe("failed");

      // 2. Agent diagnoses the failed run through MCP `diagnose_run`.
      const diagRes = await client.callTool({
        name: "diagnose_run",
        arguments: { run_id: "repair-web-1", flow: "mutated.flow.mjs" },
      });
      expect(diagRes.isError).toBeUndefined();
      expect(JSON.stringify(diagRes)).not.toContain(SECRET);
      const diagnosis = structured(diagRes) as {
        status: string;
        step?: string;
        failedAction?: { selector?: string; location?: string };
        trace?: { screen?: string };
        candidates: Array<{ selector: string }>;
      };
      expect(diagnosis.status).toBe("failed");
      expect(diagnosis.step).toBe("submit-invoice");
      expect(diagnosis.failedAction?.selector).toBe("id=invoice-number");
      expect(diagnosis.failedAction?.location).toContain("mutated.flow.mjs");
      expect(diagnosis.trace?.screen).toBeTruthy();
      expect(diagnosis.candidates.length).toBeGreaterThan(0);

      // 3. Agent patches the broken selector using the top ranked candidate from `diagnose_run`.
      const suggested = diagnosis.candidates[0]?.selector;
      expect(suggested).toBeTruthy();
      const patchedSource = readFileSync(flowPath, "utf8").replace('"id=invoice-number"', JSON.stringify(suggested));
      writeFileSync(flowPath, patchedSource);

      // 4. Agent retries the exact same run_id through MCP `retry_run` (under the server allow-list).
      const retryRes = await client.callTool({
        name: "retry_run",
        arguments: { run_id: "repair-web-1", flow: "mutated.flow.mjs" },
      });
      expect(retryRes.isError, JSON.stringify(retryRes)).toBeUndefined();
      expect(JSON.stringify(retryRes)).not.toContain(SECRET);
      expect(structured(retryRes)).toMatchObject({
        runId: "repair-web-1",
        outcome: { status: "completed" },
        summary: { model_calls: 0 },
      });
      expect(fixture.submissions.some((s) => s.invoiceNumber === "INV-REPAIR-1" && s.apiSecret === SECRET)).toBe(true);
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
      rmSync(repairDir, { recursive: true, force: true });
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
  }, 60_000);
});
