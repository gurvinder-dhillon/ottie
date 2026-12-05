import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { journalExecutorPlugin } from "@ottie-ai/journal";
import { definePlugin } from "@ottie-ai/protocol";
import type { DriverProvider, TargetDescriptor } from "@ottie-ai/protocol";
import { createAuthoringMcpServer } from "./index.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const binPath = resolve(here, "../dist/bin.js");
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-mcp-repair-"));
  dirs.push(dir);
  return dir;
}

function structured(result: Record<string, unknown>): Record<string, unknown> {
  return (result["structuredContent"] ?? {}) as Record<string, unknown>;
}

describe("@ottie-ai/mcp repair tools (PH1-T39)", () => {
  it("exposes diagnose_run and retry_run, never exposes apply_heals, and enforces the allow-list on run and retry_run", async () => {
    const dir = makeDir();
    mkdirSync(join(dir, ".ottie"), { recursive: true });
    const dbPath = join(dir, ".ottie", "journal.db");
    const SECRET = "tw-mcp-repair-secret-41e9";

    const openedUrls: string[] = [];
    const navigatedUrls: string[] = [];
    const fakeWebDriver: DriverProvider & {
      openPage(url?: string): Promise<TargetDescriptor>;
      closePage(targetId: string): Promise<void>;
      navigate(targetId: string, url: string): Promise<void>;
    } = {
      id: "playwright",
      capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
      canHandle: () => 100,
      listTargets: async () => [],
      openPage: async (url = "http://127.0.0.1:4100") => {
        openedUrls.push(url);
        return { id: "web-1", kind: "web", url };
      },
      closePage: async () => {},
      navigate: async (_targetId, url) => {
        navigatedUrls.push(url);
      },
      snapshot: async () => ({
        snapshotId: "s1",
        root: {
          ref: "@root",
          role: "window",
          name: "Portal",
          states: { enabled: true, visible: true, focused: true },
          hasChildren: false,
        },
      }),
      perform: async () => ({ ok: true }),
    };

    const kernel = new OttieKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    await kernel.registerPlugin(definePlugin({ id: "fake-web", provides: { driver: fakeWebDriver } }));
    await kernel.registerPlugin(
      definePlugin({ id: "test-secrets", provides: { secrets: { resolve: async () => SECRET } } }),
    );
    // Register secret value into masker by resolving once.
    await kernel.createDriverSecretResolver().resolve("API_SECRET");

    const flowFile = join(dir, "broken.flow.mjs");
    writeFileSync(
      flowFile,
      `export default {
        id: "repair.allowlist",
        input: { safeParse: (v) => ({ success: true, data: v }) },
        async run(ctx, input) {
          return ctx.step("open-url", async () => {
            await ctx.web.open(input.url);
            throw new Error("failed with ${SECRET}");
          }, { readOnly: true });
        },
      };\n`,
    );

    const server = createAuthoringMcpServer({
      kernel,
      cwd: dir,
      dbPath,
      allowedOrigins: ["http://127.0.0.1:4100"],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "repair-test", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["snapshot", "try_step", "run", "diagnose_run", "retry_run"]));
      expect(names).not.toContain("apply_heals");
      expect(tools.find((t) => t.name === "diagnose_run")?.description).toContain("ottie fix --apply-heals");
      expect(tools.find((t) => t.name === "retry_run")?.description).toContain("ottie fix --apply-heals");

      // `run` MUST enforce the allow-list too (Threat Model T2): the disallowed URL is never opened, and the run fails.
      const ran = await client.callTool({
        name: "run",
        arguments: { flowFile: "broken.flow.mjs", input: { url: "https://evil.example/steal" }, runId: "rep-1" },
      });
      expect(ran.isError).toBe(true);
      expect(JSON.stringify(ran)).toMatch(/not in the MCP session allow-list/i);
      expect(openedUrls.filter((u) => u !== "about:blank")).toEqual([]);

      // diagnose_run returns masked diagnosis with zero secret leakage.
      const diag = await client.callTool({
        name: "diagnose_run",
        arguments: { run_id: "rep-1", flow: "broken.flow.mjs" },
      });
      expect(diag.isError).toBeUndefined();
      expect(structured(diag)).toMatchObject({ runId: "rep-1", status: "failed", step: "open-url" });
      expect(JSON.stringify(diag)).not.toContain(SECRET);

      // retry_run MUST enforce the allow-list and block https://evil.example/steal before opening/navigating to it.
      openedUrls.length = 0;
      navigatedUrls.length = 0;
      const blocked = await client.callTool({
        name: "retry_run",
        arguments: { run_id: "rep-1", flow: "broken.flow.mjs" },
      });
      expect(blocked.isError).toBe(true);
      expect(JSON.stringify(blocked)).toMatch(/not in the MCP session allow-list/i);
      expect(openedUrls.filter((u) => u !== "about:blank")).toEqual([]);
      expect(navigatedUrls).toEqual([]);
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
    }
  });

  it("serves diagnose_run and retry_run over real stdio transport", async () => {
    const dir = makeDir();
    mkdirSync(join(dir, ".ottie"), { recursive: true });
    const dbPath = join(dir, ".ottie", "journal.db");
    writeFileSync(join(dir, "ottie.config.json"), JSON.stringify({ name: "stdio-repair", plugins: [] }));
    const flowPath = join(dir, "stdio.flow.mjs");
    writeFileSync(
      flowPath,
      `export default {
        id: "stdio.repair",
        input: { safeParse: (v) => ({ success: true, data: v }) },
        async run(ctx, input) {
          const prefix = await ctx.step("prep", () => "OK:" + input.tag, { readOnly: true });
          return ctx.step("finish", () => { throw new Error("needs patch"); }, { idempotencyKey: "finish-1" });
        },
      };\n`,
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "--cwd", dir, "--db", dbPath],
    });
    const client = new Client({ name: "stdio-repair-client", version: "0.0.0" });
    await client.connect(transport);

    try {
      const first = await client.callTool({
        name: "run",
        arguments: { flowFile: "stdio.flow.mjs", input: { tag: "v1" }, runId: "stdio-rep-1" },
      });
      expect(first.isError).toBe(true);

      const diag = await client.callTool({
        name: "diagnose_run",
        arguments: { run_id: "stdio-rep-1", flow: "stdio.flow.mjs" },
      });
      expect(diag.isError).toBeUndefined();
      expect(structured(diag)).toMatchObject({ runId: "stdio-rep-1", status: "failed", step: "finish" });

      // Patch the flow and retry over stdio with the same run_id.
      writeFileSync(
        flowPath,
        `export default {
          id: "stdio.repair",
          input: { safeParse: (v) => ({ success: true, data: v }) },
          async run(ctx, input) {
            const prefix = await ctx.step("prep", () => "OK:" + input.tag, { readOnly: true });
            return ctx.step("finish", () => prefix + ":patched", { idempotencyKey: "finish-1" });
          },
        };\n`,
      );

      const retried = await client.callTool({
        name: "retry_run",
        arguments: { run_id: "stdio-rep-1", flow: "stdio.flow.mjs" },
      });
      expect(retried.isError).toBeUndefined();
      expect(structured(retried)).toMatchObject({
        runId: "stdio-rep-1",
        outcome: { status: "completed", result: "OK:v1:patched" },
        summary: { model_calls: 0 },
      });
    } finally {
      await client.close();
    }
  }, 30_000);
});
