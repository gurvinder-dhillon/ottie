import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import type { Page } from "playwright";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

/** Scans the journal's database and its WAL files (recent writes live in journal.db-wal). */
function journalContains(db: string, text: string): boolean {
  return ["", "-wal", "-shm"].some((suffix) => existsSync(db + suffix) && readFileSync(db + suffix).includes(text));
}

// PH0-T16 end to end in a real browser: a flow written with the SDK fills the local web fixture (with a secret),
// submits it once, and a resumed run replays the step instead of submitting again. Runs in the web-fixtures CI job.

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const SECRET = "tw-sdk-browser-secret-31c9a0";
const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;
let dir: string;

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-sdk-browser-"));
});

afterAll(async () => {
  await fixture?.close();
  rmSync(dir, { recursive: true, force: true });
});

const submitInvoice = workflow({
  id: "finance.submit-invoice",
  input: z.object({ portal: z.string().url(), invoice: z.string(), amount: z.number().positive() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("id=invoice-amount").fill(input.amount.toFixed(2));
        await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await page.locator("role=button[name='Submit Invoice']").click();
        return String(await page.locator("role=text[name='Invoice Submitted']").read());
      },
      { postCondition: () => page.locator("role=text[name='Invoice Submitted']").isVisible() },
    );
  },
});

describe("@taskwright/sdk in a real browser (Playwright)", () => {
  it("runs a flow against the web fixture, injects the secret in the driver, and never submits twice", async () => {
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(
        definePlugin({
          id: "test-secrets",
          provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
        }),
      );
      const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
      await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver } }));
      const db = join(dir, "journal.db");
      await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
      const runtime = createRuntime({ kernel });
      const input = { portal: fixture.url, invoice: "INV-SDK-1", amount: 1250 };

      const first = await runtime.run(submitInvoice, input, { runId: "browser-1" });
      expect(first).toEqual({ status: "completed", runId: "browser-1", result: "Invoice Submitted", resumed: false });
      expect(fixture.submissions).toHaveLength(1);
      expect(fixture.submissions[0]).toMatchObject({
        invoiceNumber: "INV-SDK-1",
        amount: "1250.00",
        apiSecret: SECRET,
      });

      const again = await runtime.run(submitInvoice, input, { runId: "browser-1" });
      expect(again).toMatchObject({ status: "completed", resumed: true });
      expect(fixture.submissions).toHaveLength(1);

      // The page the flow opened was closed at the end of each run, and the secret is in neither the journal
      // nor the driver's redacted action events.
      expect(await driver.listTargets()).toEqual([]);
      expect(journalContains(db, SECRET)).toBe(false);
      expect(JSON.stringify(driver.events)).not.toContain(SECRET);

      // Structured run events (PH0-T11): zero model calls, all 5 actions recorded, zero secret leakage.
      const events = await runtime.events("browser-1");
      const summary = await runtime.eventSummary("browser-1");
      expect(summary.model_calls).toBe(0);
      expect(summary.actions_completed).toBe(5);
      expect(JSON.stringify(events)).not.toContain(SECRET);
    } finally {
      await kernel.dispose();
    }
  }, 60_000);

  it("runs stock Playwright code inside a durable step: replayed on resume, never submitted twice (PH1-T33)", async () => {
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(
        definePlugin({
          id: "test-secrets",
          provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
        }),
      );
      const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
      await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver } }));
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "raw.db") }));
      const runtime = createRuntime({ kernel });
      let crash = true;
      const flow = workflow({
        id: "t.raw-playwright",
        input: z.object({ portal: z.string().url(), invoice: z.string() }),
        async run(ctx, input) {
          const page = await ctx.web.open(input.portal);
          const status = await ctx.step(
            "submit-with-playwright",
            async () => {
              const pw = page.playwright<Page>(); // the raw Playwright page: existing code runs unchanged
              await pw.fill("#invoice-number", input.invoice);
              await pw.fill("#invoice-amount", "99.00");
              await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET")); // secrets: by reference
              await pw.getByRole("button", { name: "Submit Invoice" }).click();
              return String(await pw.getByTestId("submission-status").textContent());
            },
            { retry: "never" },
          );
          await ctx.step(
            "after",
            () => {
              if (crash) throw new Error("the worker crashed here");
              return "ok";
            },
            { readOnly: true },
          );
          return status;
        },
      });
      const input = { portal: fixture.url, invoice: "INV-RAW-1" };
      expect(await runtime.run(flow, input, { runId: "raw-1" })).toMatchObject({ status: "failed", step: "after" });
      crash = false;
      const resumed = await runtime.run(flow, input, { runId: "raw-1" });
      expect(resumed).toMatchObject({
        status: "completed",
        resumed: true,
        result: expect.stringContaining("INV-RAW-1"),
      });
      expect(fixture.submissions.filter((s) => s.invoiceNumber === "INV-RAW-1")).toHaveLength(1);
      expect(fixture.submissions.find((s) => s.invoiceNumber === "INV-RAW-1")?.apiSecret).toBe(SECRET);
      expect(journalContains(join(dir, "raw.db"), SECRET)).toBe(false);
    } finally {
      await kernel.dispose();
    }
  }, 60_000);
});
