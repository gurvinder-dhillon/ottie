// SPDX-License-Identifier: Apache-2.0
// The provider TCK and the driver's end-to-end checks against the real agent and the Swing fixture. CI only
// (.github/workflows/java-provider.yml, under Xvfb, once per JDK): it needs OTTIE_JAVA_HOME, the agent jar
// (scripts/build-agent.mjs) and the fixture (fixtures/java-swing/build.mjs). Skipped when OTTIE_JAVA_HOME is unset,
// so nothing Java runs on a developer's machine by accident.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatTckReport, runProviderTck } from "@ottie-ai/provider-tck";
import type { TckAdapter } from "@ottie-ai/provider-tck";
import type { UiNode } from "@ottie-ai/protocol";
import { matchSelector } from "@ottie-ai/locators";
import { describe, expect, it } from "vitest";
import { createJavaProvider } from "./provider.js";
import type { JavaProvider } from "./provider.js";

const javaHome = process.env["OTTIE_JAVA_HOME"];
const fixtureJar = fileURLToPath(new URL("../../../fixtures/java-swing/dist/swing-fixture.jar", import.meta.url));
const launcher = process.env["OTTIE_JAVA_LAUNCHER"]; // a jpackage launcher, to run the same through JAVA_TOOL_OPTIONS
const SECRET = `s3cr3t-${Date.now().toString(36)}`;

function find(node: UiNode, pred: (n: UiNode) => boolean): UiNode | undefined {
  if (pred(node)) return node;
  for (const c of node.children ?? []) {
    const f = find(c, pred);
    if (f) return f;
  }
  return undefined;
}

function provider(): JavaProvider {
  return createJavaProvider({
    ...(javaHome ? { javaHome } : {}),
    secretResolver: { resolve: async () => SECRET },
  });
}

const launch = (p: JavaProvider) => (launcher ? p.launchApp(launcher) : p.launchApp(fixtureJar));

describe.skipIf(!javaHome)(
  `provider-java against the Swing fixture (${launcher ? "jpackage launcher" : "jar"})`,
  () => {
    it("has the fixture", () => {
      expect(existsSync(fixtureJar) || Boolean(launcher)).toBe(true);
    });

    it("passes the provider TCK", async () => {
      const adapter: TckAdapter = {
        name: "provider-java",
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
            screenshotCase: { region: { x: 20, y: 60, w: 40, h: 40 } },
            timeoutBudgetMs: 10_000,
            trackedPids: () => p.pids(),
            cleanup: async () => p.dispose?.(),
          };
        },
      };
      const report = await runProviderTck(adapter);
      console.log(formatTckReport(report));
      expect(report.passed, formatTckReport(report)).toBe(true);
    }, 180_000);

    it("resolves existing locators against the Java tree and drives the fixture, with secrets only at typing", async () => {
      const p = provider();
      try {
        const target = await launch(p);
        const at = async (selector: string) => {
          const root = (await p.snapshot(target.id)).root;
          const [match] = matchSelector(root, selector);
          if (!match) throw new Error(`no match for ${selector}`);
          return match.ref;
        };
        const act = async (selector: string, action: Parameters<JavaProvider["perform"]>[2]) => {
          const r = await p.perform(target.id, await at(selector), action);
          if (!r.ok) throw new Error(`${selector}: ${r.error.code} ${r.error.message}`);
          return r;
        };
        await act("id=invoiceNumber", { kind: "fill", value: "INV-7" });
        await act("role=textbox[name='Amount']", { kind: "fill", value: "12.50" });
        await act("id=apiSecret", { kind: "fill", value: { $secret: "API_SECRET" } });
        await act("role=combobox[name='Currency']", { kind: "select", value: "USD" });
        await act("role=checkbox[name='Urgent']", { kind: "check", checked: true });
        await act("role=button[name='Submit Invoice']", { kind: "click" });
        const status = await act("id=status", { kind: "read" });
        expect(status.value).toBe("Submitted INV-7 for 12.50 USD (urgent)");
        const root = JSON.stringify((await p.snapshot(target.id)).root);
        expect(root).not.toContain(SECRET);
        await act("role=cell[name='INV-2']", { kind: "click" });
        expect((await act("id=selection", { kind: "read" })).value).toBe("Selected INV-2");
        await act("role=tab[name='History']", { kind: "click" });
        await act("role=button[name='Confirm…']", { kind: "click" });
        await act("role=button[name='OK']", { kind: "click" }); // the snapshot is of the open modal dialog
        expect((await act("id=status", { kind: "read" })).value).toBe("Confirmed");
        const shot = await (p.captureScreenshot as NonNullable<JavaProvider["captureScreenshot"]>)(
          target.id,
          undefined,
          { redactSensitive: true },
        );
        expect(shot.byteLength).toBeGreaterThan(100);
      } finally {
        await p.dispose?.();
      }
    }, 120_000);
  },
);
