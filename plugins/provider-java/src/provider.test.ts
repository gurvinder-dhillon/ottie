// SPDX-License-Identifier: Apache-2.0
// The driver against a fake agent (scripts/fake-agent.mjs), started as a native launcher: everything but Swing
// itself, on any machine and without Java. The same driver runs against the real agent in src/tck.java.test.ts (CI).

import { fileURLToPath } from "node:url";
import { runProviderTck, formatTckReport } from "@ottie-ai/provider-tck";
import type { TckAdapter } from "@ottie-ai/provider-tck";
import { ActionResultSchema, SnapshotResultSchema } from "@ottie-ai/protocol";
import type { UiNode } from "@ottie-ai/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { defaultAgentJar, explainEarlyExit, JavaAgentLaunchError, launchCommand } from "./agent.js";
import { createJavaProvider } from "./provider.js";
import type { JavaProvider } from "./provider.js";

const fake = fileURLToPath(new URL("../scripts/fake-agent.mjs", import.meta.url));
const SECRET = "fake-secret-value";

function provider(): JavaProvider {
  return createJavaProvider({
    agentJar: fake, // only checked for existence: the fake reads JAVA_TOOL_OPTIONS
    secretResolver: {
      resolve: async (name) => (name === "API_SECRET" ? SECRET : Promise.reject(new Error(`unknown secret ${name}`))),
    },
    callTimeoutMs: 5000,
  });
}

function launch(p: JavaProvider, mode = "ok", timeoutMs = 10_000) {
  return p.launchApp(process.execPath, {
    args: [fake],
    env: { FAKE_AGENT_MODE: mode, FAKE_AGENT_EXPECT_SECRET: SECRET },
    timeoutMs,
  });
}

function find(node: UiNode, pred: (n: UiNode) => boolean): UiNode | undefined {
  if (pred(node)) return node;
  for (const c of node.children ?? []) {
    const f = find(c, pred);
    if (f) return f;
  }
  return undefined;
}

let current: JavaProvider | undefined;
afterEach(async () => {
  await current?.dispose?.();
  current = undefined;
});

describe("launchCommand", () => {
  it("runs a jar with -javaagent, a main class with -cp, and a native launcher through JAVA_TOOL_OPTIONS", () => {
    const agent = "-javaagent:/a.jar=connect=127.0.0.1:1";
    const jar = launchCommand(
      { app: "/apps/billing.jar", javaHome: "/jdk", jvmArgs: ["-Xmx1g"], args: ["--x"] },
      agent,
    );
    expect(jar.command).toMatch(/[/\\]jdk[/\\]bin[/\\]java(\.exe)?$/);
    expect(jar.args).toEqual([agent, "-Xmx1g", "-jar", "/apps/billing.jar", "--x"]);
    expect(jar.toolOptions).toBeUndefined();
    const cp = launchCommand({ app: "", mainClass: "com.acme.Main", classPath: ["a.jar", "b.jar"] }, agent);
    expect(cp.args.slice(0, 2)).toEqual([agent, "-cp"]);
    expect(cp.args.slice(3)).toEqual(["com.acme.Main"]);
    const native = launchCommand({ app: "/opt/Billing/bin/Billing", args: ["-q"] }, agent);
    expect(native).toEqual({ command: "/opt/Billing/bin/Billing", args: ["-q"], toolOptions: agent });
  });
});

describe("defaultAgentJar", () => {
  it("is in dist/, whether the driver runs compiled or from its source", () => {
    const jar = (url: string) => defaultAgentJar(url).split(/[/\\]/).slice(-3).join("/");
    expect(jar("file:///pkg/provider-java/dist/agent.js")).toBe("provider-java/dist/ottie-java-agent.jar");
    expect(jar("file:///pkg/provider-java/src/agent.ts")).toBe("provider-java/dist/ottie-java-agent.jar");
    expect(jar(new URL("./agent.ts", import.meta.url).href)).toBe("provider-java/dist/ottie-java-agent.jar");
  });
});

describe("explainEarlyExit", () => {
  it("says how to fix a runtime without java.instrument", () => {
    const e = explainEarlyExit(1, "Module java.instrument may be missing from runtime image.");
    expect(e).toBeInstanceOf(JavaAgentLaunchError);
    expect(e.message).toMatch(/--add-modules java\.instrument/);
  });
  it("quotes only the agent's own line, never the app's output", () => {
    const e = explainEarlyExit(
      3,
      "app printed INV-7 here\n[ottie-java-agent] not started: refusing non-loopback address 10.0.0.1\n",
    );
    expect(e.message).toMatch(/refusing non-loopback/);
    expect(e.message).not.toMatch(/INV-7/);
  });
});

describe("the Java driver against the fake agent", () => {
  it("launches, snapshots canonical nodes and acts through the agent", async () => {
    const p = (current = provider());
    const target = await launch(p);
    expect(target).toMatchObject({
      kind: "desktop",
      title: "Fake Swing App",
      nativeAttrs: { toolkit: "java", protocol: 1 },
    });
    expect(await p.listTargets()).toEqual([target]);
    expect(p.canHandle(target)).toBe(100);
    expect(p.canHandle({ id: "web-1", kind: "web" })).toBe(0);

    const snap = SnapshotResultSchema.parse(await p.snapshot(target.id));
    const invoice = find(snap.root, (n) => n.automationId === "invoiceNumber");
    expect(invoice).toMatchObject({ role: "textbox", name: "Invoice number", bounds: { x: 10, y: 10, w: 200, h: 20 } });

    const ok = (r: unknown) => expect(ActionResultSchema.parse(r)).toMatchObject({ ok: true });
    ok(await p.perform(target.id, invoice?.ref as string, { kind: "fill", value: "INV-7" }));
    const secret = find(snap.root, (n) => n.automationId === "apiSecret");
    ok(await p.perform(target.id, secret?.ref as string, { kind: "fill", value: { $secret: "API_SECRET" } }));
    ok(
      await p.perform(target.id, find(snap.root, (n) => n.automationId === "currency")?.ref as string, {
        kind: "select",
        value: "USD",
      }),
    );
    const urgent = find(snap.root, (n) => n.automationId === "urgent")?.ref as string;
    ok(await p.perform(target.id, urgent, { kind: "check", checked: true }));
    ok(await p.perform(target.id, urgent, { kind: "check", checked: true })); // already checked: no toggle
    expect(await p.perform(target.id, urgent, { kind: "read", property: "checked" })).toMatchObject({ value: true });
    ok(
      await p.perform(target.id, find(snap.root, (n) => n.automationId === "submit")?.ref as string, { kind: "click" }),
    );
    const status = find((await p.snapshot(target.id)).root, (n) => n.automationId === "status");
    expect(status?.name).toBe("Submitted INV-7 USD (urgent) with the secret");
    expect(await p.perform(target.id, secret?.ref as string, { kind: "read", property: "value" })).toMatchObject({
      value: null,
    });
  });

  it("clicking a table cell selects it", async () => {
    const p = (current = provider());
    const target = await launch(p);
    const root = (await p.snapshot(target.id)).root;
    const cell = find(root, (n) => n.role === "cell" && n.name === "INV-2");
    expect(cell).toBeDefined();
    expect(await p.perform(target.id, cell?.ref as string, { kind: "click" })).toMatchObject({ ok: true });
    expect(find((await p.snapshot(target.id)).root, (n) => n.automationId === "status")?.name).toBe("Selected INV-2");
  });

  it("snapshots an open modal dialog, and maps agent errors to action errors", async () => {
    const p = (current = provider());
    const target = await launch(p);
    const root = (await p.snapshot(target.id)).root;
    await p.perform(target.id, find(root, (n) => n.automationId === "confirm")?.ref as string, { kind: "click" });
    const dialog = (await p.snapshot(target.id)).root;
    expect(dialog).toMatchObject({ role: "dialog", name: "Confirm submission" });
    await p.perform(target.id, find(dialog, (n) => n.automationId === "ok")?.ref as string, { kind: "click" });
    expect((await p.snapshot(target.id)).root.role).toBe("window");

    const label = find(root, (n) => n.automationId === "status")?.ref as string;
    expect(await p.perform(target.id, label, { kind: "fill", value: "x" })).toMatchObject({
      ok: false,
      error: { code: "ELEMENT_NOT_ACTIONABLE" },
    });
    expect(await p.perform(target.id, "2/0#91", { kind: "click" })).toMatchObject({
      ok: false,
      error: { code: "STALE_REF", retryable: true },
    });
    expect(
      await p.perform(target.id, find(root, (n) => n.automationId === "currency")?.ref as string, {
        kind: "select",
        value: "JPY",
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "ELEMENT_NOT_ACTIONABLE" },
    });
    expect(await p.perform(target.id, label, { kind: "press", key: "Enter" })).toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED_ACTION" },
    });
    expect(
      await p.perform(target.id, find(root, (n) => n.automationId === "apiSecret")?.ref as string, {
        kind: "fill",
        value: { $secret: "NOPE" },
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "SECRET_RESOLUTION_FAILED" },
    });
  });

  it("masks fields that received a secret in screenshots, on request", async () => {
    const p = (current = provider());
    const target = await launch(p);
    const root = (await p.snapshot(target.id)).root;
    await p.perform(target.id, find(root, (n) => n.automationId === "apiSecret")?.ref as string, {
      kind: "fill",
      value: { $secret: "API_SECRET" },
    });
    const { pixelAt, pngSize } = await import("@ottie-ai/imaging");
    const plain = await (p.captureScreenshot as NonNullable<typeof p.captureScreenshot>)(target.id);
    expect(pngSize(plain)).toEqual({ width: 400, height: 300 });
    const redacted = await (p.captureScreenshot as NonNullable<typeof p.captureScreenshot>)(target.id, undefined, {
      redactSensitive: true,
    });
    expect(pixelAt(redacted, 50, 50)).toEqual([0, 0, 0, 255]); // inside the secret field (x 10..210, y 40..60)
    expect(pixelAt(plain, 50, 50)).toEqual([255, 255, 255, 255]);
  });

  it("explains a runtime without java.instrument, refuses other protocols and wrong tokens, and kills what it started", async () => {
    const p = (current = provider());
    await expect(launch(p, "instrument")).rejects.toThrow(/--add-modules java\.instrument/);
    await expect(launch(p, "protocol-2")).rejects.toThrow(/protocol 2/);
    await expect(launch(p, "wrong-token", 1500)).rejects.toThrow(/did not connect|exited/);
    await expect(launch(p, "silent", 1500)).rejects.toThrow(/did not connect/);
    expect(p.pids()).toEqual([]);
    expect(await p.listTargets()).toEqual([]);
  });

  it("returns TARGET_NOT_FOUND for unknown targets and closes apps on dispose", async () => {
    const p = (current = provider());
    const target = await launch(p);
    expect(await p.perform("nope", "1/0", { kind: "click" })).toMatchObject({
      ok: false,
      error: { code: "TARGET_NOT_FOUND" },
    });
    const [pid] = p.pids();
    await p.dispose?.();
    await p.dispose?.();
    expect(() => process.kill(pid as number, 0)).toThrow();
    expect(await p.listTargets()).toEqual([]);
    void target;
  });
});

describe("provider TCK against the fake agent", () => {
  it("passes every check", async () => {
    const adapter: TckAdapter = {
      name: "provider-java (fake agent)",
      host: "in-process",
      async setup() {
        const p = provider();
        const target = await launch(p);
        return {
          provider: p,
          target,
          unhandledTarget: { id: "web-1", kind: "web" },
          fillCase: { findRef: (root) => find(root, (n) => n.automationId === "invoiceNumber")?.ref, value: "INV-9" },
          staleRefCase: {
            findTargetRef: (root) => find(root, (n) => n.automationId === "invoiceNumber")?.ref,
            async invalidate(provider, targetId, root) {
              await provider.perform(targetId, find(root, (n) => n.automationId === "reload")?.ref as string, {
                kind: "click",
              });
            },
            action: { kind: "fill", value: "x" },
          },
          screenshotCase: { region: { x: 10, y: 10, w: 40, h: 40 } },
          trackedPids: () => p.pids(),
          cleanup: async () => p.dispose?.(),
        };
      },
    };
    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
  }, 60_000);
});
