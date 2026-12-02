import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocator } from "@taskwright/locators";
import { formatTckReport, runProviderTck } from "@taskwright/provider-tck";
import type { TckAdapter } from "@taskwright/provider-tck";
import type { UiNode } from "@taskwright/protocol";
import { createPlaywrightProvider } from "./index.js";

interface WebFixtureServer {
  url: string;
  submissions: Array<{
    id: number;
    invoiceNumber: string;
    amount: string;
    apiSecret: string;
    department: string;
    autoApprove: boolean;
  }>;
  close(): Promise<void>;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtureServerPath = resolve(here, "../../../fixtures/web/server.mjs");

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

describe("@taskwright/provider-playwright browser integration & TCK (PH0-T07)", () => {
  let fixture: WebFixtureServer;

  beforeAll(async () => {
    const mod = (await import(pathToFileURL(fixtureServerPath).href)) as {
      startWebFixtureServer(): Promise<WebFixtureServer>;
    };
    fixture = await mod.startWebFixtureServer();
  });

  afterAll(async () => {
    await fixture.close();
  });

  it("passes the full Provider TCK v0 against the local web fixture", async () => {
    const adapter: TckAdapter = {
      name: "provider-playwright (chromium)",
      host: "in-process",
      async setup() {
        const provider = createPlaywrightProvider({ headless: true });
        const target = await provider.openPage(fixture.url);

        return {
          provider,
          target,
          unhandledTarget: {
            id: "desktop-1",
            kind: "desktop",
            appName: "Finder",
          },
          fillCase: {
            findRef: (root) => findNode(root, (n) => n.role === "textbox" && n.automationId === "invoice-number")?.ref,
            value: "INV-TCK-001",
          },
          staleRefCase: {
            findTargetRef: (root) => findNode(root, (n) => n.role === "button" && n.name === "Submit Invoice")?.ref,
            async invalidate(_drv, targetId) {
              // Navigating to /reports invalidates all refs from the portal snapshot.
              await provider.navigate(targetId, `${fixture.url}/reports`);
            },
          },
          timeoutBudgetMs: 10_000,
          async cleanup() {
            await provider.dispose?.();
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
    expect(report.passedCount).toBe(6);
  }, 30_000);

  it("automates form fill, blind secret injection, navigation, download, and screenshot capture with zero secret leakage", async () => {
    const SECRET_VALUE = "tw-super-secret-value-9f8e7d6c";
    const provider = createPlaywrightProvider({
      headless: true,
      secretResolver: {
        async resolve(name) {
          if (name === "FIXTURE_API_SECRET") {
            return SECRET_VALUE;
          }
          throw new Error(`Unknown secret ${name}`);
        },
      },
    });

    try {
      const target = await provider.openPage(fixture.url);

      // Fill form via @taskwright/locators (Playwright-style chained locators).
      await createLocator(provider, target.id, "id=invoice-number").fill("INV-2026-42");
      await createLocator(provider, target.id, "id=invoice-amount").fill("1250.00");
      await createLocator(provider, target.id, "id=api-secret").fill({
        $secret: "FIXTURE_API_SECRET",
      });
      await createLocator(provider, target.id, "id=department").select("engineering");
      await createLocator(provider, target.id, "id=auto-approve").check(true);

      // Snapshot after secret injection MUST NOT contain the raw secret value.
      const snapBeforeSubmit = await provider.snapshot(target.id);
      const snapJson = JSON.stringify(snapBeforeSubmit);
      expect(snapJson).not.toContain(SECRET_VALUE);

      // Reading the password field value MUST be redacted.
      const secretRead = await createLocator(provider, target.id, "id=api-secret").read("value");
      expect(secretRead.ok).toBe(true);
      if (secretRead.ok) {
        expect(secretRead.value).toBe("[REDACTED]");
      }

      // Trigger download and verify CSV content.
      const download = await provider.waitForDownload(target.id, () =>
        createLocator(provider, target.id, "id=download-csv").click(),
      );
      expect(download.suggestedFilename()).toBe("invoices.csv");
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();
      if (downloadPath) {
        const csv = readFileSync(downloadPath, "utf8");
        expect(csv).toContain("INV-1001,250.00,approved");
      }

      // Submit the form and verify navigation + server received the real injected secret.
      await createLocator(provider, target.id, "role=button[name='Submit Invoice']").click();
      const statusText = await createLocator(provider, target.id, "id=submission-status").read("text");
      expect(statusText.ok).toBe(true);
      if (statusText.ok) {
        expect(String(statusText.value)).toContain("INV-2026-42 (engineering)");
      }

      const lastSubmission = fixture.submissions[fixture.submissions.length - 1];
      expect(lastSubmission).toMatchObject({
        invoiceNumber: "INV-2026-42",
        amount: "1250.00",
        apiSecret: SECRET_VALUE,
        department: "engineering",
        autoApprove: true,
      });

      // Navigate back to portal and then to /reports via link click.
      await createLocator(provider, target.id, "role=link[name='Back to Portal']").click();
      await createLocator(provider, target.id, "role=link[name='Go to Reports']").click();
      const reportCount = await createLocator(provider, target.id, "id=report-count").read("text");
      expect(reportCount.ok).toBe(true);
      if (reportCount.ok) {
        expect(String(reportCount.value)).toContain("Total submissions:");
      }

      // Capture PNG screenshot and optionally save to artifacts dir.
      const png = await provider.captureScreenshot?.(target.id);
      expect(png).toBeDefined();
      expect(png?.byteLength).toBeGreaterThan(100);
      // PNG magic header: 89 50 4E 47
      expect(Array.from(png?.slice(0, 4) ?? [])).toEqual([0x89, 0x50, 0x4e, 0x47]);

      const artifactsDir = process.env["TASKWRIGHT_TEST_ARTIFACTS_DIR"];
      if (artifactsDir && png) {
        mkdirSync(artifactsDir, { recursive: true });
        writeFileSync(join(artifactsDir, "web-fixture-reports.png"), png);
      }

      // Final Threat Model T1 artifact scan: ZERO occurrences of SECRET_VALUE in all events & snapshots.
      const allEventsJson = JSON.stringify(provider.events);
      expect(allEventsJson).not.toContain(SECRET_VALUE);
      expect(allEventsJson).toContain("[REDACTED:$secret:FIXTURE_API_SECRET]");
    } finally {
      await provider.dispose?.();
    }
  }, 30_000);
});
