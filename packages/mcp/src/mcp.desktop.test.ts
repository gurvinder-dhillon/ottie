// #226: the authoring MCP server's `snapshot` and `try_step` on Linux and Windows apps, through the same desktop
// driver as macOS (mcp.macos.test.ts), against each OS's fixture app. CI only (.github/workflows/desktop-provider.yml):
// Linux under Xvfb with an AT-SPI bus, Windows in a maintainer-approved run.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { getExecutor, journalExecutorPlugin } from "@ottie-ai/journal";
import { definePlugin } from "@ottie-ai/protocol";
import { createAgentDesktopProvider } from "@ottie-ai/provider-agent-desktop";
import { createAuthoringMcpServer } from "./index.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const os = process.platform === "linux" ? "linux" : process.platform === "win32" ? "windows" : undefined;

interface Fixture {
  exePath: string;
  appName: string;
}

function structured(result: Record<string, unknown>): Record<string, unknown> {
  return (result["structuredContent"] ?? {}) as Record<string, unknown>;
}

function fixturePids(fixture: Fixture): number[] {
  try {
    const out =
      os === "windows"
        ? execFileSync("tasklist", ["/FI", `IMAGENAME eq ${fixture.appName}`, "/FO", "CSV", "/NH"], {
            encoding: "utf8",
          })
            .split(/\r?\n/)
            .filter((l) => l.startsWith(`"${fixture.appName}"`))
            .map((l) => l.split('","')[1] ?? "")
            .join(" ")
        : execFileSync("pgrep", ["-f", fixture.exePath], { encoding: "utf8" });
    return out
      .trim()
      .split(/\s+/)
      .map((s) => Number.parseInt(s.replaceAll('"', ""), 10))
      .filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}

describe.skipIf(os === undefined || process.env["OTTIE_DESKTOP_INTEGRATION"] !== "1")(
  `@ottie-ai/mcp desktop targets on ${os ?? "?"} (#226)`,
  () => {
    let fixture: Fixture;
    let dir: string;

    beforeAll(async () => {
      if (os === "windows") {
        const mod = (await import(pathToFileURL(resolve(here, "../../../fixtures/windows-app/build.mjs")).href)) as {
          buildWindowsFixtureApp(): Fixture;
        };
        fixture = mod.buildWindowsFixtureApp();
      } else {
        const mod = (await import(pathToFileURL(resolve(here, "../../../fixtures/linux-app/fixture.mjs")).href)) as {
          linuxFixtureApp(): Fixture;
        };
        fixture = mod.linuxFixtureApp();
      }
      dir = mkdtempSync(join(tmpdir(), "tw-mcp-desktop-"));
    }, 120_000);

    afterAll(() => {
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("drives snapshot (skeleton + drill) and try_step against the fixture app, refuses other apps, journals nothing and leaks nothing", async () => {
      const kernel = new OttieKernel();
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
      await kernel.registerPlugin(
        definePlugin({ id: "provider-agent-desktop", provides: { driver: createAgentDesktopProvider() } }),
      );
      const server = createAuthoringMcpServer({ kernel, cwd: dir, allowedApps: [fixture.exePath] });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: `ottie-mcp-${os}-test`, version: "0.0.1" });

      try {
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

        // Threat Model T2: an app that is not on the list is refused before anything launches.
        const other = os === "windows" ? "notepad.exe" : "gnome-calculator";
        const denied = await client.callTool({ name: "snapshot", arguments: { app: other } });
        expect(denied.isError).toBe(true);
        expect(structured(denied)["code"]).toBe("TARGET_NOT_ALLOWED");

        const skeleton = await client.callTool({
          name: "snapshot",
          arguments: { app: fixture.exePath, skeleton: true, maxDepth: 1 },
        });
        expect(skeleton.isError, JSON.stringify(skeleton)).toBeUndefined();
        const targetId = String(structured(skeleton)["targetId"]);
        const skeletonText = String(structured(skeleton)["snapshot"]);
        expect(skeletonText).toContain("UNTRUSTED");
        // The compact snapshot drops unnamed containers, so a small window may need no drill hint: then drill into
        // the window's own ref, as an agent would.
        const drillRef = /drill rootRef=(e\d+)/.exec(skeletonText)?.[1] ?? /\[ref=(e\d+)\]/.exec(skeletonText)?.[1];
        expect(drillRef, skeletonText).toBeTruthy();
        const drilled = await client.callTool({ name: "snapshot", arguments: { targetId, rootRef: drillRef } });
        expect(drilled.isError).toBeUndefined();

        const full = String(
          structured(await client.callTool({ name: "snapshot", arguments: { targetId } }))["snapshot"],
        );
        expect(full).toContain("Submit Invoice");
        expect(full).toContain('id="invoice-number"');
        expect(full).toContain('id="submission-status"');

        const invoice = `INV-MCP-${os?.toUpperCase()}-1`;
        const fill = await client.callTool({
          name: "try_step",
          arguments: { targetId, action: "fill", selector: "id=invoice-number", value: invoice },
        });
        expect(structured(fill)).toMatchObject({ ok: true, journaled: false });

        // The tool's own rule: never click a control that submits. Toggle the checkbox and read the field back instead.
        const check = await client.callTool({
          name: "try_step",
          arguments: { targetId, action: "check", selector: "id=auto-approve" },
        });
        expect(structured(check), JSON.stringify(check)).toMatchObject({ ok: true, journaled: false });
        const read = await client.callTool({
          name: "try_step",
          arguments: { targetId, action: "read", selector: "id=invoice-number", property: "value" },
        });
        expect(structured(read)["value"]).toBe(invoice);

        expect(await getExecutor(kernel.services).listRuns()).toEqual([]);
      } finally {
        await client.close();
        await server.dispose();
        await kernel.dispose();
      }
      expect(fixturePids(fixture)).toEqual([]);
    }, 120_000);
  },
);
