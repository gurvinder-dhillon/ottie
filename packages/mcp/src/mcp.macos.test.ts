import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { definePlugin } from "@taskwright/protocol";
import { createAgentDesktopProvider } from "@taskwright/provider-agent-desktop";
import { createAuthoringMcpServer } from "./index.js";

function structured(result: Record<string, unknown>): Record<string, unknown> {
  return (result["structuredContent"] ?? {}) as Record<string, unknown>;
}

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
  // One desktop and one fixture app for every checkout and agent on this Mac: wait for any other macOS test run.
  let releaseDesktop: (() => void) | undefined;
  beforeAll(async () => {
    const lock = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href)) as {
      acquireDesktopLock(opts: { label: string }): Promise<() => void>;
    };
    releaseDesktop = await lock.acquireDesktopLock({ label: "packages/mcp/src/mcp.macos.test.ts" });
  }, 11 * 60_000);
  afterAll(() => releaseDesktop?.());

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

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "taskwright-mcp-macos-test", version: "0.0.1" });

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      // Threat Model T2: non-allow-listed app is rejected.
      const denied = await client.callTool({ name: "snapshot", arguments: { app: "Calculator" } });
      expect(denied.isError).toBe(true);
      expect(structured(denied)["code"]).toBe("TARGET_NOT_ALLOWED");

      // 1. Skeleton snapshot of the macOS fixture window.
      const skeleton = await client.callTool({
        name: "snapshot",
        arguments: {
          app: fixture.bundleId,
          appName: fixture.appName,
          skeleton: true,
          maxDepth: 1,
        },
      });
      expect(skeleton.isError).toBeUndefined();
      const targetId = String(structured(skeleton)["targetId"]);
      const skeletonText = String(structured(skeleton)["snapshot"]);
      expect(skeletonText).toContain("UNTRUSTED");
      expect(skeletonText).toContain("drill rootRef=");

      const drillRef = /drill rootRef=(e\d+)/.exec(skeletonText)?.[1];
      expect(drillRef).toBeTruthy();

      // 2. Drill into the truncated container (or full window) to inspect controls.
      const drilled = await client.callTool({
        name: "snapshot",
        arguments: {
          targetId,
          rootRef: drillRef,
        },
      });
      expect(drilled.isError).toBeUndefined();
      const fullSnap = await client.callTool({ name: "snapshot", arguments: { targetId } });
      expect(fullSnap.isError).toBeUndefined();
      const fullText = String(structured(fullSnap)["snapshot"]);
      expect(fullText).toContain("Invoice Number");
      expect(fullText).toContain("Submit Invoice");
      expect(fullText).toContain('id="invoice-number"');
      expect(fullText).toContain('id="submission-status"');

      // 3. Drive fill, click, and read via try_step using id= selectors (must not journal).
      const fillRes = await client.callTool({
        name: "try_step",
        arguments: {
          targetId,
          action: "fill",
          selector: "id=invoice-number",
          value: "INV-MCP-MAC-1",
        },
      });
      expect(fillRes.isError).toBeUndefined();
      expect(structured(fillRes)).toMatchObject({ ok: true, journaled: false });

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
          selector: "role=textbox[name='Invoice Number']",
          property: "value",
        },
      });
      expect(structured(readRes)["value"]).toBe("INV-MCP-MAC-1");

      // Fresh snapshot confirms UI updated.
      const afterSnap = await client.callTool({ name: "snapshot", arguments: { targetId } });
      expect(String(structured(afterSnap)["snapshot"])).toContain("Submitted: INV-MCP-MAC-1");

      // Confirm try_step never wrote to the journal.
      expect(await getExecutor(kernel.services).listRuns()).toEqual([]);
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
    }

    // Safety: zero leaked TaskwrightFixture processes.
    expect(listFixturePids(fixture.appName)).toEqual([]);
  }, 90_000);
});
