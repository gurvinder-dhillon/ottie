import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocator } from "@taskwright/locators";
import { formatTckReport, runProviderTck } from "@taskwright/provider-tck";
import type { TckAdapter, TckReport } from "@taskwright/provider-tck";
import type { UiNode } from "@taskwright/protocol";
import { createAgentDesktopCliRunner, createAgentDesktopProvider } from "./index.js";
import type { AgentDesktopRunner } from "./index.js";

interface BuiltFixture {
  appName: string;
  bundleId: string;
  appPath: string;
  binaryPath: string;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtureBuildPath = resolve(here, "../../../fixtures/macos-app/build.mjs");

function findNode(root: UiNode, pred: (n: UiNode) => boolean): UiNode | undefined {
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (pred(cur)) return cur;
    if (cur.children) {
      for (const ch of cur.children) stack.push(ch);
    }
  }
  return undefined;
}

function getFrontmostAppName(): string {
  try {
    const asn = execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim();
    const info = execFileSync("lsappinfo", ["info", "-only", "name", asn], { encoding: "utf8" });
    return info.split("=").pop()?.replaceAll('"', "").trim() ?? "unknown";
  } catch {
    return "unknown";
  }
}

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

describe.skipIf(process.platform !== "darwin")(
  "@taskwright/provider-agent-desktop macOS integration & TCK (PH0-T08)",
  () => {
    // One desktop and one fixture app for every checkout and agent on this Mac: wait for any other macOS test run.
    let releaseDesktop: (() => void) | undefined;
    beforeAll(async () => {
      const lock = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href)) as {
        acquireDesktopLock(opts: { label: string }): Promise<() => void>;
      };
      releaseDesktop = await lock.acquireDesktopLock({
        label: "plugins/provider-agent-desktop/src/macos.integration.test.ts",
      });
    }, 11 * 60_000);
    afterAll(() => releaseDesktop?.());

    let fixture: BuiltFixture;
    let tckReport: TckReport | undefined;
    /** Screenshots need Screen Recording; everything else needs only Accessibility (agent-desktop's macOS guide). */
    let screenRecording = "unknown";

    beforeAll(async () => {
      const mod = (await import(pathToFileURL(fixtureBuildPath).href)) as {
        buildMacosFixtureApp(): BuiltFixture;
      };
      fixture = mod.buildMacosFixtureApp();

      const probe = createAgentDesktopProvider();
      try {
        const perms = await probe.getPermissions();
        screenRecording = perms.screenRecording;
        if (perms.accessibility !== "granted") {
          throw new Error(
            `macOS Accessibility permission is "${perms.accessibility}". ` +
              `Grant Accessibility to the terminal/app running this test (System Settings > Privacy & Security > Accessibility), then re-run.`,
          );
        }
      } finally {
        await probe.dispose?.();
      }
    }, 60_000);

    it("passes the full Provider TCK v0 against TaskwrightFixture.app", async () => {
      const adapter: TckAdapter = {
        name: "provider-agent-desktop (macOS TaskwrightFixture.app)",
        host: "in-process",
        async setup() {
          const provider = createAgentDesktopProvider();
          const target = await provider.launchApp(fixture.bundleId, {
            appName: fixture.appName,
            forceCloseOnDispose: true,
          });

          return {
            provider,
            target,
            unhandledTarget: {
              id: "web-1",
              kind: "web",
              url: "https://example.com",
            },
            fillCase: {
              findRef: (root) =>
                findNode(
                  root,
                  (n) => n.role === "textbox" && (n.automationId === "invoice-number" || n.name === "Invoice Number"),
                )?.ref,
              value: "INV-MACOS-TCK-001",
            },
            staleRefCase: {
              findTargetRef: (root) => findNode(root, (n) => n.role === "button" && n.name === "Submit Invoice")?.ref,
              async invalidate(drv, targetId, root) {
                // Click "Switch View" to remove "Submit Invoice" from the native AX tree,
                // then re-snapshot so the old ref is genuinely stale.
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
            timeoutBudgetMs: 15_000,
            async cleanup() {
              await provider.dispose?.();
            },
          };
        },
      };

      const report = await runProviderTck(adapter);
      tckReport = report;
      if (screenRecording !== "granted") {
        // The one check that needs Screen Recording may fail only for that reason; every other check must pass.
        const failed = report.checks.filter((c) => !c.passed);
        expect(
          failed.map((c) => c.id),
          formatTckReport(report),
        ).toEqual(["screenshot-capture"]);
        expect(failed[0]?.error).toMatch(/Screen Recording/);
        console.warn(
          `[macOS TCK] screenshot-capture not proven: Screen Recording is "${screenRecording}" for the app running ` +
            "these tests (System Settings > Privacy & Security > Screen Recording). The other 7 checks passed.",
        );
      } else {
        expect(report.passed, formatTckReport(report)).toBe(true);
        expect(report.passedCount).toBe(8);
      }
      // Headless: screenshots are checked; coordinate actions need the headed opt-in (the test below) (PH1-T07).
      expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual(["coordinate-actions"]);

      const reportPath = process.env["TASKWRIGHT_MACOS_REPORT_PATH"];
      if (reportPath) {
        writeFileSync(
          reportPath,
          `${JSON.stringify(
            {
              platform: process.platform,
              arch: process.arch,
              node: process.version,
              timestamp: new Date().toISOString(),
              tck: report,
            },
            null,
            2,
          )}\n`,
        );
      }
    }, 120_000);

    // PH1-T07: coordinate click and type need physical input, which moves the real cursor: only when asked for.
    it.skipIf(process.env["TASKWRIGHT_MACOS_PHYSICAL"] !== "1")(
      "passes the screenshot and coordinate TCK checks with the headed opt-in (TASKWRIGHT_MACOS_PHYSICAL=1)",
      async () => {
        const adapter: TckAdapter = {
          name: "provider-agent-desktop (macOS TaskwrightFixture.app, headed)",
          host: "in-process",
          async setup() {
            const provider = createAgentDesktopProvider({ headed: true });
            const target = await provider.launchApp(fixture.bundleId, {
              appName: fixture.appName,
              forceCloseOnDispose: true,
            });
            // Element bounds are on screen; coordinate actions take window points.
            const { root } = await createLocator(provider, target.id, "id=invoice-amount")
              .resolve()
              .then(() => provider.snapshot(target.id));
            const origin = root.bounds ?? { x: 0, y: 0, w: 0, h: 0 };
            const centre = (id: string) => {
              const b = findNode(root, (n) => n.automationId === id)?.bounds;
              if (!b) throw new Error(`no bounds for ${id}`);
              return { x: Math.round(b.x - origin.x + b.w / 2), y: Math.round(b.y - origin.y + b.h / 2) };
            };
            const node = async (id: string) =>
              findNode((await provider.snapshot(target.id)).root, (n) => n.automationId === id);
            return {
              provider,
              target,
              screenshotCase: { region: { x: 0, y: 0, w: 120, h: 80 } },
              coordinateCase: {
                click: centre("auto-approve"),
                verifyClick: async () => (await node("auto-approve"))?.states.checked === true,
                type: { ...centre("invoice-amount"), text: "42.50" },
                verifyType: async () => (await node("invoice-amount"))?.value === "42.50",
              },
              trackedPids: () => provider.getTrackedPids(),
              timeoutBudgetMs: 15_000,
              async cleanup() {
                await provider.dispose?.();
              },
            };
          },
        };
        const report = await runProviderTck(adapter);
        expect(report.passed, formatTckReport(report)).toBe(true);
        expect(report.checks.filter((c) => c.skipped)).toEqual([]);
      },
      120_000,
    );

    it("fills, clicks, reads, injects secrets blindly, and preserves background focus", async () => {
      const SECRET_VALUE = "tw-macos-secret-918273";
      const frontBefore = getFrontmostAppName();

      const provider = createAgentDesktopProvider({
        secretResolver: {
          async resolve(name) {
            if (name === "MACOS_API_SECRET") return SECRET_VALUE;
            throw new Error(`Unknown secret ${name}`);
          },
        },
      });

      try {
        const target = await provider.launchApp(fixture.bundleId, {
          appName: fixture.appName,
          forceCloseOnDispose: true,
        });

        await createLocator(provider, target.id, "id=invoice-number").fill("INV-2026-MAC");
        await createLocator(provider, target.id, "id=invoice-amount").fill("450.00");
        await createLocator(provider, target.id, "id=api-secret").fill({
          $secret: "MACOS_API_SECRET",
        });
        await createLocator(provider, target.id, "id=auto-approve").check(true);

        // Verify headless click leaves frontmost app unchanged when fixture is not frontmost.
        const frontBeforeClick = getFrontmostAppName();
        await createLocator(provider, target.id, "id=submit-invoice").click();
        const frontAfterClick = getFrontmostAppName();
        if (frontBeforeClick !== fixture.appName) {
          expect(frontAfterClick).toBe(frontBeforeClick);
        }

        // Read back the filled value via perform(read) + locator.
        const invoiceRead = await createLocator(provider, target.id, "id=invoice-number").read("value");
        expect(invoiceRead.ok).toBe(true);
        if (invoiceRead.ok) {
          expect(invoiceRead.value).toBe("INV-2026-MAC");
        }

        // PH1-T28: id=submission-status selects the fixture's status label directly via AXIdentifier.
        const statusLocator = createLocator(provider, target.id, "id=submission-status");
        await statusLocator.waitFor({ hasText: "Submitted: INV-2026-MAC (450.00, approved, secret-set)" });
        const statusNode = await statusLocator.resolve();
        expect(statusNode.automationId).toBe("submission-status");
        expect(String(statusNode.value ?? statusNode.name)).toContain(
          "Submitted: INV-2026-MAC (450.00, approved, secret-set)",
        );

        // Threat Model T1: zero secret leakage in snapshots and events.
        const snap = await provider.snapshot(target.id);
        expect(JSON.stringify(snap)).not.toContain(SECRET_VALUE);
        expect(JSON.stringify(provider.events)).not.toContain(SECRET_VALUE);
        expect(JSON.stringify(provider.events)).toContain("[REDACTED:$secret:MACOS_API_SECRET]");

        // Record frontmost app info if report path is set.
        expect(frontBefore).toBeTruthy();
        // The TCK passed, or failed only its screenshot check for want of Screen Recording (see the TCK test).
        const tckFailures = (tckReport?.checks ?? []).filter((c) => !c.passed).map((c) => c.id);
        expect(
          screenRecording === "granted" ? tckFailures : tckFailures.filter((id) => id !== "screenshot-capture"),
        ).toEqual([]);
      } finally {
        await provider.dispose?.();
      }
    }, 60_000);

    it("leaves zero leaked processes across repeated launch/dispose chaos cycles", async () => {
      for (let cycle = 0; cycle < 3; cycle++) {
        const provider = createAgentDesktopProvider();
        try {
          const target = await provider.launchApp(fixture.bundleId, {
            appName: fixture.appName,
            forceCloseOnDispose: true,
          });
          const snap = await provider.snapshot(target.id);
          expect(snap.root.role).toBe("window");
        } finally {
          await provider.dispose?.();
        }
        expect(listFixturePids(fixture.appName)).toEqual([]);
      }
    }, 90_000);

    it("resolves id=submission-status and waitFor via native pushdown with zero snapshots and benchmarks latency (PH1-T40)", async () => {
      const realRunner = createAgentDesktopCliRunner();
      const commandCounts = { snapshot: 0, find: 0, wait: 0 };
      const countingRunner: AgentDesktopRunner = {
        exec(args, execOpts) {
          const cmd = args[0];
          if (cmd === "snapshot") commandCounts.snapshot += 1;
          else if (cmd === "find") commandCounts.find += 1;
          else if (cmd === "wait") commandCounts.wait += 1;
          return realRunner.exec(args, execOpts);
        },
        getActiveChildPids: () => realRunner.getActiveChildPids(),
        dispose: () => realRunner.dispose(),
      };

      const provider = createAgentDesktopProvider({ runner: countingRunner });
      try {
        const target = await provider.launchApp(fixture.bundleId, {
          appName: fixture.appName,
          forceCloseOnDispose: true,
        });

        // 1. Native pushdown path: zero snapshots for id=submission-status resolve, waitFor(hasText), and button waitFor.
        const statusLoc = createLocator(provider, target.id, "id=submission-status");
        const node = await statusLoc.resolve();
        expect(node.automationId).toBe("submission-status");
        expect(String(node.value ?? node.name)).toContain("Ready");
        await statusLoc.waitFor({ hasText: "Ready", timeoutMs: 5_000 });
        await createLocator(provider, target.id, "role=button[name='Submit Invoice']").waitFor({ timeoutMs: 5_000 });
        await createLocator(provider, target.id, "text=Ready").waitFor({ timeoutMs: 5_000 });

        expect(commandCounts.snapshot).toBe(0);
        expect(commandCounts.find).toBeGreaterThanOrEqual(2);
        expect(commandCounts.wait).toBeGreaterThanOrEqual(2);

        // 2. Benchmark before (pushdown: false / snapshot) vs after (pushdown: true / native find+wait).
        const iterations = 5;
        const tPushStart = performance.now();
        for (let i = 0; i < iterations; i++) {
          await createLocator(provider, target.id, "id=submission-status", { pushdown: true }).waitFor({
            hasText: "Ready",
            timeoutMs: 5_000,
          });
        }
        const pushdownAvgMs = Number(((performance.now() - tPushStart) / iterations).toFixed(1));
        expect(commandCounts.snapshot).toBe(0);

        const tSnapStart = performance.now();
        for (let i = 0; i < iterations; i++) {
          await createLocator(provider, target.id, "id=submission-status", { pushdown: false }).waitFor({
            hasText: "Ready",
            timeoutMs: 5_000,
          });
        }
        const snapshotAvgMs = Number(((performance.now() - tSnapStart) / iterations).toFixed(1));
        expect(commandCounts.snapshot).toBe(iterations);

        console.log(
          `[PH1-T40 benchmark] id=submission-status waitFor (avg over ${iterations} runs): ` +
            `snapshot=${snapshotAvgMs}ms vs native-pushdown=${pushdownAvgMs}ms ` +
            `(snapshots: ${commandCounts.snapshot} vs 0)`,
        );
      } finally {
        await provider.dispose?.();
      }
    }, 60_000);

    it("snapshots secondary surfaces (--surface menubar) and reports headless refusals without focus theft (PH1-T41)", async () => {
      const provider = createAgentDesktopProvider();
      try {
        const target = await provider.launchApp(fixture.bundleId, {
          appName: fixture.appName,
          forceCloseOnDispose: true,
        });

        // 1. Secondary surface snapshot: menubar succeeds via --app + --surface menubar.
        const menuSnap = await provider.snapshot(target.id, { surface: "menubar" });
        expect(menuSnap.root.role).toBe("menu");
        expect(menuSnap.root.children?.length ?? 0).toBeGreaterThan(0);

        // 2. Headless refusals (hover, right-click, double-click) return structured PERMISSION_DENIED with --headed guidance,
        //    and default actions (click) leave the frontmost app unchanged.
        const btnNode = await createLocator(provider, target.id, "id=submit-invoice").resolve();
        const frontBefore = getFrontmostAppName();

        const hoverRes = await provider.perform(target.id, btnNode.ref, { kind: "hover" });
        expect(hoverRes.ok).toBe(false);
        if (!hoverRes.ok) {
          expect(hoverRes.error.code).toBe("PERMISSION_DENIED");
          expect(hoverRes.error.retryable).toBe(false);
          expect(hoverRes.error.message).toContain("--headed");
        }

        const rightClickRes = await provider.perform(target.id, btnNode.ref, { kind: "click", button: "right" });
        expect(rightClickRes.ok).toBe(false);
        if (!rightClickRes.ok) {
          expect(rightClickRes.error.code).toBe("PERMISSION_DENIED");
          expect(rightClickRes.error.message).toContain("--headed");
        }

        const dblClickRes = await provider.perform(target.id, btnNode.ref, { kind: "click", clickCount: 2 });
        expect(dblClickRes.ok).toBe(false);
        if (!dblClickRes.ok) {
          expect(dblClickRes.error.code).toBe("PERMISSION_DENIED");
          expect(dblClickRes.error.message).toContain("--headed");
        }

        // Scroll on a non-scrollable button returns UNSUPPORTED_ACTION.
        const scrollRes = await provider.perform(target.id, btnNode.ref, { kind: "scroll", deltaY: 100 });
        expect(scrollRes.ok).toBe(false);
        if (!scrollRes.ok) {
          expect(scrollRes.error.code).toBe("UNSUPPORTED_ACTION");
        }

        // Default semantic click still succeeds with zero focus theft.
        const clickRes = await provider.perform(target.id, btnNode.ref, { kind: "click" });
        expect(clickRes.ok).toBe(true);
        const frontAfter = getFrontmostAppName();
        if (frontBefore !== fixture.appName) {
          expect(frontAfter).toBe(frontBefore);
        }
      } finally {
        await provider.dispose?.();
      }
    }, 60_000);
  },
);
