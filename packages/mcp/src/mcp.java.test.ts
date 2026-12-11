// SPDX-License-Identifier: Apache-2.0
// #226: the authoring MCP server's `snapshot` and `try_step` on a Java Swing app, through the Java driver
// (@ottie-ai/provider-java), routed by the `java:` prefix on the app. CI only (.github/workflows/java-provider.yml,
// under Xvfb): it needs OTTIE_JAVA_HOME, the agent jar and the Swing fixture, so nothing Java runs on a developer's
// machine by accident.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { getExecutor, journalExecutorPlugin } from "@ottie-ai/journal";
import { definePlugin } from "@ottie-ai/protocol";
import { createJavaProvider } from "@ottie-ai/provider-java";
import { createAuthoringMcpServer } from "./index.js";

const javaHome = process.env["OTTIE_JAVA_HOME"];
const fixtureJar = fileURLToPath(new URL("../../../fixtures/java-swing/dist/swing-fixture.jar", import.meta.url));

function structured(result: Record<string, unknown>): Record<string, unknown> {
  return (result["structuredContent"] ?? {}) as Record<string, unknown>;
}

describe.skipIf(!javaHome)("@ottie-ai/mcp Java targets (#226)", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tw-mcp-java-"));
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("has the fixture", () => {
    expect(existsSync(fixtureJar)).toBe(true);
  });

  it("refuses a java: app when the project does not load the Java driver, naming the plugin to add", async () => {
    const kernel = new OttieKernel();
    const server = createAuthoringMcpServer({ kernel, cwd: dir, allowedApps: [`java:${fixtureJar}`] });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ottie-mcp-java-missing", version: "0.0.1" });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const result = await client.callTool({ name: "snapshot", arguments: { app: `java:${fixtureJar}` } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("@ottie-ai/provider-java");
    } finally {
      await client.close();
      await server.dispose();
      await kernel.dispose();
    }
  });

  it("drives snapshot and try_step on the Swing fixture, allows only java: entries, journals nothing and leaks nothing", async () => {
    const kernel = new OttieKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    const java = createJavaProvider({ ...(javaHome ? { javaHome } : {}) });
    await kernel.registerPlugin(definePlugin({ id: "provider-java", provides: { driver: java } }));
    // The plain path is allowed for the OS driver only: it must not open the Java driver too.
    const server = createAuthoringMcpServer({ kernel, cwd: dir, allowedApps: [fixtureJar] });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ottie-mcp-java-test", version: "0.0.1" });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const denied = await client.callTool({ name: "snapshot", arguments: { app: `java:${fixtureJar}` } });
      expect(denied.isError).toBe(true);
      expect(structured(denied)["code"]).toBe("TARGET_NOT_ALLOWED");
      expect(await java.listTargets()).toEqual([]);
    } finally {
      await client.close();
      await server.dispose();
    }

    const allowed = createAuthoringMcpServer({ kernel, cwd: dir, allowedApps: [`java:${fixtureJar}`] });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client2 = new Client({ name: "ottie-mcp-java-test-2", version: "0.0.1" });
    try {
      await Promise.all([allowed.connect(st), client2.connect(ct)]);

      const skeleton = await client2.callTool({
        name: "snapshot",
        arguments: { app: `java:${fixtureJar}`, skeleton: true },
      });
      expect(skeleton.isError, JSON.stringify(skeleton)).toBeUndefined();
      const targetId = String(structured(skeleton)["targetId"]);
      expect(String(structured(skeleton)["snapshot"])).toContain("UNTRUSTED");

      const full = String(
        structured(await client2.callTool({ name: "snapshot", arguments: { targetId } }))["snapshot"],
      );
      expect(full).toContain("Submit Invoice");
      expect(full).toContain('id="invoiceNumber"');
      expect(full).toContain('id="urgent"');

      const invoice = "INV-MCP-JAVA-1";
      const fill = await client2.callTool({
        name: "try_step",
        arguments: { targetId, action: "fill", selector: "id=invoiceNumber", value: invoice },
      });
      expect(structured(fill), JSON.stringify(fill)).toMatchObject({ ok: true, journaled: false });
      // Never click a control that submits: toggle the checkbox and read the field back instead.
      const check = await client2.callTool({
        name: "try_step",
        arguments: { targetId, action: "check", selector: "id=urgent" },
      });
      expect(structured(check), JSON.stringify(check)).toMatchObject({ ok: true, journaled: false });
      const read = await client2.callTool({
        name: "try_step",
        arguments: { targetId, action: "read", selector: "id=invoiceNumber", property: "value" },
      });
      expect(structured(read)["value"], JSON.stringify(read)).toBe(invoice);

      expect(await getExecutor(kernel.services).listRuns()).toEqual([]);
    } finally {
      await client2.close();
      await allowed.dispose();
    }
    // The server closed the app it launched.
    expect(await java.listTargets()).toEqual([]);
    await kernel.dispose();
  }, 120_000);
});
