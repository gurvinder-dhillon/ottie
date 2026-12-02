import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { definePlugin } from "@taskwright/protocol";
import { createAgentDesktopProvider } from "@taskwright/provider-agent-desktop";
import { McpStdioClient, createAuthoringMcpServer, serveAuthoringMcp } from "./index.js";

interface BuiltFixture {
  appName: string;
  bundleId: string;
  appPath: string;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtureBuildPath = resolve(here, "../../../fixtures/macos-app/build.mjs");

function listFixturePids(appName: string): number[] {
  try {
    const out = execFileSync("pgrep", ["-x", appName], { encoding: "utf8" }).trim();
    if (!out) return [];
    return out
      .split(/\s+/)
      .map((s) => Number.parseInt(s, 10))
      .filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}

describe.skipIf(process.platform !== "darwin")("@taskwright/mcp desktop targets on macOS (PH0-T15)", () => {
  let fixture: BuiltFixture;
  let dir: string;

  beforeAll(async () => {
    const mod = (await import(pathToFileURL(fixtureBuildPath).href)) as {
      buildMacosFixtureApp(): BuiltFixture;
    };
    fixture = mod.buildMacosFixtureApp();
    dir = mkdtempSync(join(tmpdir(), "tw-mcp-macos-"));

    const probe = createAgentDesktopProvider();
    try {
      const perms = await probe.getPermissions();
      if (perms.accessibility !== "granted") {
        throw new Error(
          `macOS Accessibility permission is "${perms.accessibility}". ` +
            "Grant Accessibility to the terminal/app running this test, then re-run.",
        );
      }
    } finally {
      await probe.dispose?.();
    }
  }, 60_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("drives snapshot (skeleton + drill) and try_step against TaskwrightFixture.app over stdio MCP with zero leaked processes", async () => {
    const dbPath = join(dir, "journal.db");
    const kernel = new TaskwrightKernel();
    const desktopDriver = createAgentDesktopProvider();
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    await kernel.registerPlugin(definePlugin({ id: "provider-agent-desktop", provides: { driver: desktopDriver } }));

    const server = createAuthoringMcpServer({
      kernel,
      cwd: dir,
      allowedApps: [fixture.bundleId, fixture.appName],
    });

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const serving = serveAuthoringMcp(server, clientToServer, serverToClient);
    const client = new McpStdioClient(clientToServer, serverToClient);

    try {
      await client.initialize();

      // Threat Model T2: non-allow-listed app is rejected.
      const denied = await client.callTool("snapshot", { app: "Calculator" });
      expect(denied.isError).toBe(true);
      expect(denied.structuredContent?.["code"]).toBe("TARGET_NOT_ALLOWED");

      // 1. Skeleton snapshot of the macOS fixture window.
      const skeleton = await client.callTool("snapshot", {
        app: fixture.bundleId,
        appName: fixture.appName,
        skeleton: true,
        maxDepth: 1,
      });
      expect(skeleton.isError).toBeUndefined();
      const targetId = String(skeleton.structuredContent?.["targetId"]);
      const skeletonText = String(skeleton.structuredContent?.["snapshot"]);
      expect(skeletonText).toContain("UNTRUSTED");
      expect(skeletonText).toContain("drill rootRef=");

      const drillRef = /drill rootRef=(e\d+)/.exec(skeletonText)?.[1];
      expect(drillRef).toBeTruthy();

      // 2. Drill into the truncated container (or full window) to inspect controls.
      const drilled = await client.callTool("snapshot", {
        targetId,
        rootRef: drillRef,
      });
      expect(drilled.isError).toBeUndefined();
      const fullSnap = await client.callTool("snapshot", { targetId });
      expect(fullSnap.isError).toBeUndefined();
      const fullText = String(fullSnap.structuredContent?.["snapshot"]);
      expect(fullText).toContain("Invoice Number");
      expect(fullText).toContain("Submit Invoice");

      // 3. Drive fill, click, and read via try_step (must not journal).
      const fillRes = await client.callTool("try_step", {
        targetId,
        action: "fill",
        selector: "role=textbox[name='Invoice Number']",
        value: "INV-MCP-MAC-1",
      });
      expect(fillRes.isError).toBeUndefined();
      expect(fillRes.structuredContent).toMatchObject({ ok: true, journaled: false });

      const clickRes = await client.callTool("try_step", {
        targetId,
        action: "click",
        selector: "role=button[name='Submit Invoice']",
      });
      expect(clickRes.isError).toBeUndefined();

      const readRes = await client.callTool("try_step", {
        targetId,
        action: "read",
        selector: "role=textbox[name='Invoice Number']",
        property: "value",
      });
      expect(readRes.structuredContent?.["value"]).toBe("INV-MCP-MAC-1");

      // Fresh snapshot confirms UI updated.
      const afterSnap = await client.callTool("snapshot", { targetId });
      expect(String(afterSnap.structuredContent?.["snapshot"])).toContain("Submitted: INV-MCP-MAC-1");

      // Confirm try_step never wrote to the journal.
      expect(await getExecutor(kernel.services).listRuns()).toEqual([]);
    } finally {
      client.close();
      clientToServer.end();
      await serving;
      await kernel.dispose();
    }

    // Safety: zero leaked TaskwrightFixture processes.
    expect(listFixturePids(fixture.appName)).toEqual([]);
  }, 90_000);
});
