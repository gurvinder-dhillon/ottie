import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createLocalRuntime, newRunId, summarizeRunEvents, workflow, z } from "./index.js";

interface WebFixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
const webFixturePath = resolve(here, "../../../fixtures/web/server.mjs");

describe("createLocalRuntime in Chromium (PH1-T42)", () => {
  it("runs a real web flow end to end with only @taskwright/sdk imported", async () => {
    const SECRET = "tw-local-rt-web-secret-99d1";
    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;

    const dir = mkdtempSync(resolve(tmpdir(), "tw-local-rt-browser-"));
    const mod = (await import(pathToFileURL(webFixturePath).href)) as {
      startWebFixtureServer(): Promise<WebFixture>;
    };
    const fixture = await mod.startWebFixtureServer();

    const flow = workflow({
      id: "local.submit-invoice",
      input: z.object({ url: z.string().url(), invoice: z.string() }),
      async run(ctx, input) {
        const page = await ctx.web.open(input.url);
        return ctx.step("submit", async () => {
          await page.locator("id=invoice-number").fill(input.invoice);
          await page.locator("role=textbox[name='Amount']").fill("99.50");
          await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
          await page.locator("role=button[name='Submit Invoice']").click();
          const status = page.locator("id=submission-status");
          await status.waitFor({ hasText: input.invoice });
          return status.textContent();
        });
      },
    });

    try {
      await using runtime = await createLocalRuntime({ cwd: dir, project: "quickstart" });
      const runId = newRunId();
      const outcome = await runtime.run(flow, { url: fixture.url, invoice: "INV-LOCAL-1" }, { runId });
      expect(outcome).toMatchObject({ status: "completed" });
      if (outcome.status === "completed") {
        expect(outcome.result).toContain("INV-LOCAL-1");
        expect(outcome.result).not.toContain(SECRET);
      }
      expect(fixture.submissions[0]).toMatchObject({
        invoiceNumber: "INV-LOCAL-1",
        amount: "99.50",
        apiSecret: SECRET,
      });
      const events = await runtime.events(runId);
      expect(summarizeRunEvents(events, runId).model_calls).toBe(0);
      expect(JSON.stringify(events)).not.toContain(SECRET);
    } finally {
      await fixture.close();
      rmSync(dir, { recursive: true, force: true });
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
  }, 60_000);
});
