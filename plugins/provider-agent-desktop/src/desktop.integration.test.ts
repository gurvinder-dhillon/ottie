// Linux (PH1-T06) and Windows (PH1-T05): the provider TCK and the integration checks the macOS suite runs, against
// each OS's own fixture app. CI only: Linux under Xvfb with an AT-SPI bus (.github/workflows/desktop-provider.yml),
// Windows in a maintainer-approved run. macOS keeps its own suite (macos.integration.test.ts).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocator } from "@ottie-ai/locators";
import { formatTckReport, runProviderTck } from "@ottie-ai/provider-tck";
import type { TckAdapter, TckReport } from "@ottie-ai/provider-tck";
import type { UiNode } from "@ottie-ai/protocol";
import { createAgentDesktopCliRunner, createAgentDesktopProvider } from "./index.js";
import type { AgentDesktopRunner } from "./index.js";

type AgentDesktopProvider = ReturnType<typeof createAgentDesktopProvider>;

const here = fileURLToPath(new URL(".", import.meta.url));
const os = process.platform === "linux" ? "linux" : process.platform === "win32" ? "windows" : undefined;
const reportPath = process.env["OTTIE_DESKTOP_REPORT_PATH"];

interface Fixture {
  exePath: string;
  appName: string;
}

function findNode(root: UiNode, pred: (n: UiNode) => boolean): UiNode | undefined {
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (pred(cur)) return cur;
    for (const ch of cur.children ?? []) stack.push(ch);
  }
  return undefined;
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

/** Evidence for the PR: our own fixture's tree only (never another app's). */
function writeEvidence(name: string, data: unknown): void {
  if (!reportPath) return;
  const dir = resolve(dirname(reportPath), "evidence");
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, name), `${JSON.stringify(data, null, 2)}\n`);
}

async function launch(provider: AgentDesktopProvider, fixture: Fixture) {
  return provider.launchApp(fixture.exePath, { forceCloseOnDispose: true, timeoutMs: 30_000 });
}

describe.skipIf(os === undefined || process.env["OTTIE_DESKTOP_INTEGRATION"] !== "1")(
  `@ottie-ai/provider-agent-desktop ${os ?? "?"} integration & TCK (PH1-T05, PH1-T06)`,
  () => {
    let fixture: Fixture;
    let tckReport: TckReport | undefined;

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
      const probe = createAgentDesktopProvider();
      try {
        const perms = await probe.getPermissions();
        writeEvidence("status.json", perms);
        expect(perms.accessibility, "agent-desktop status: the accessibility bus must answer").toBe("granted");
      } finally {
        await probe.dispose?.();
      }
    }, 120_000);

    afterAll(() => {
      expect(fixturePids(fixture)).toEqual([]);
    });

    it("records the fixture's accessibility tree as evidence", async () => {
      const provider = createAgentDesktopProvider();
      try {
        const target = await launch(provider, fixture);
        const snap = await provider.snapshot(target.id);
        writeEvidence("fixture-snapshot.json", { target, root: snap.root });
        expect(snap.root.role).toBe("window");
        expect(findNode(snap.root, (n) => n.role === "button" && n.name === "Submit Invoice")).toBeDefined();
      } finally {
        await provider.dispose?.();
      }
    }, 90_000);

    it("passes the Provider TCK against the fixture app", async () => {
      const adapter: TckAdapter = {
        name: `provider-agent-desktop (${os} fixture)`,
        host: "in-process",
        async setup() {
          const provider = createAgentDesktopProvider();
          const target = await launch(provider, fixture);
          return {
            provider,
            target,
            unhandledTarget: { id: "web-1", kind: "web", url: "https://example.com" },
            fillCase: {
              findRef: (root) =>
                findNode(
                  root,
                  (n) => n.role === "textbox" && (n.automationId === "invoice-number" || n.name === "Invoice Number"),
                )?.ref,
              value: `INV-${os?.toUpperCase()}-TCK-001`,
            },
            staleRefCase: {
              findTargetRef: (root) => findNode(root, (n) => n.role === "button" && n.name === "Submit Invoice")?.ref,
              async invalidate(drv, targetId, root) {
                const switchRef = findNode(root, (n) => n.role === "button" && n.name === "Switch View")?.ref;
                if (switchRef) {
                  await drv.perform(targetId, switchRef, { kind: "click" });
                  await drv.snapshot(targetId);
                } else {
                  provider.invalidateTarget(targetId);
                }
              },
            },
            trackedPids: () => provider.getTrackedPids(),
            timeoutBudgetMs: 20_000,
            async cleanup() {
              await provider.dispose?.();
            },
          };
        },
      };

      const report = await runProviderTck(adapter);
      tckReport = report;
      if (reportPath) {
        writeFileSync(
          reportPath,
          `${JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, timestamp: new Date().toISOString(), tck: report }, null, 2)}\n`,
        );
      }
      expect(report.passed, formatTckReport(report)).toBe(true);
      // Headless: coordinate actions need the headed opt-in, as on macOS (PH1-T07).
      expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual(["coordinate-actions"]);
    }, 180_000);

    it("fills, clicks, reads and injects a secret blindly", async () => {
      const SECRET_VALUE = `tw-${os}-secret-918273`;
      const provider = createAgentDesktopProvider({
        secretResolver: {
          async resolve(name) {
            if (name === "DESKTOP_API_SECRET") return SECRET_VALUE;
            throw new Error(`Unknown secret ${name}`);
          },
        },
      });
      try {
        const target = await launch(provider, fixture);
        await createLocator(provider, target.id, "id=invoice-number").fill(`INV-2026-${os?.toUpperCase()}`);
        await createLocator(provider, target.id, "id=invoice-amount").fill("450.00");
        await createLocator(provider, target.id, "id=api-secret").fill({ $secret: "DESKTOP_API_SECRET" });
        await createLocator(provider, target.id, "id=auto-approve").check(true);
        await createLocator(provider, target.id, "id=submit-invoice").click();

        const invoiceRead = await createLocator(provider, target.id, "id=invoice-number").read("value");
        expect(invoiceRead.ok && invoiceRead.value).toBe(`INV-2026-${os?.toUpperCase()}`);

        const expected = `Submitted: INV-2026-${os?.toUpperCase()} (450.00, approved, secret-set)`;
        const statusLocator = createLocator(provider, target.id, "id=submission-status");
        await statusLocator.waitFor({ hasText: expected });
        const statusNode = await statusLocator.resolve();
        expect(String(statusNode.value ?? statusNode.name)).toContain(expected);

        // Threat Model T1: the secret never appears in snapshots or events.
        const snap = await provider.snapshot(target.id);
        expect(JSON.stringify(snap)).not.toContain(SECRET_VALUE);
        expect(JSON.stringify(provider.events)).not.toContain(SECRET_VALUE);
        expect(JSON.stringify(provider.events)).toContain("[REDACTED:$secret:DESKTOP_API_SECRET]");
        expect((tckReport?.checks ?? []).filter((c) => !c.passed).map((c) => c.id)).toEqual([]);
      } finally {
        await provider.dispose?.();
      }
    }, 90_000);

    it("leaves zero leaked processes across repeated launch/dispose cycles", async () => {
      for (let cycle = 0; cycle < 3; cycle++) {
        const provider = createAgentDesktopProvider();
        try {
          const target = await launch(provider, fixture);
          expect((await provider.snapshot(target.id)).root.role).toBe("window");
        } finally {
          await provider.dispose?.();
        }
        expect(fixturePids(fixture)).toEqual([]);
      }
    }, 150_000);

    it("resolves id= and waitFor through native find/wait without snapshots (PH1-T40)", async () => {
      const real = createAgentDesktopCliRunner();
      const counts = { snapshot: 0, find: 0, wait: 0 };
      const runner: AgentDesktopRunner = {
        exec(args, execOpts) {
          const cmd = args[0];
          if (cmd === "snapshot" || cmd === "find" || cmd === "wait") counts[cmd] += 1;
          return real.exec(args, execOpts);
        },
        getActiveChildPids: () => real.getActiveChildPids(),
        dispose: () => real.dispose(),
      };
      const provider = createAgentDesktopProvider({ runner });
      try {
        const target = await launch(provider, fixture);
        // Evidence: what native wait/find return for text on this OS, scoped as the driver scopes them.
        const appName = target.appName ?? fixture.appName;
        writeEvidence("text-pushdown.json", {
          appName,
          wait: await real.exec(["wait", "--app", appName, "--text", "Ready", "--timeout", "3000"], {
            allowFail: true,
            timeoutMs: 8_000,
          }),
          find: await real.exec(["find", "--app", appName, "--text", "Ready"], { allowFail: true, timeoutMs: 8_000 }),
        });
        const node = await createLocator(provider, target.id, "id=submission-status").resolve();
        expect(String(node.value ?? node.name)).toContain("Ready");
        await createLocator(provider, target.id, "role=button[name='Submit Invoice']").waitFor({ timeoutMs: 10_000 });
        await createLocator(provider, target.id, "text=Ready").waitFor({ timeoutMs: 10_000 });
        writeEvidence("pushdown-counts.json", counts);
        expect(counts.snapshot).toBe(0);
        expect(counts.find + counts.wait).toBeGreaterThanOrEqual(2);
      } finally {
        await provider.dispose?.();
      }
    }, 90_000);
  },
);
