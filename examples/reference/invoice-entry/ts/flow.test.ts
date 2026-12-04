// SPDX-License-Identifier: Apache-2.0
// Reference automation #1 (TypeScript): invoice-entry against fixtures/web.

import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv } from "../../shared/harness.js";

interface WebFixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
const webFixturePath = resolve(here, "../../../../fixtures/web/server.mjs");

export const invoiceEntryFlow = workflow({
  id: "ref.invoice-entry",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), invoice: z.string().min(1), amount: z.string().min(1) }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("role=textbox[name='Amount']").fill(input.amount);
        await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await page.locator("role=button[name='Submit Invoice']").click();
        const status = page.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoice });
        return { confirmation: await status.textContent() };
      },
      { postCondition: (res) => res.confirmation.includes(input.invoice) },
    );
  },
});

describe("reference/invoice-entry (TS)", () => {
  it("submits an invoice with secret auth, post-condition, and zero model calls", async () => {
    const SECRET = "tw-ref-invoice-secret-7a1c";
    const mod = (await import(pathToFileURL(webFixturePath).href)) as {
      startWebFixtureServer(): Promise<WebFixture>;
    };
    const fixture = await mod.startWebFixtureServer();
    const env = await createReferenceEnv("invoice-entry", { PORTAL_API_SECRET: SECRET });

    try {
      const outcome = await env.runtime.run(
        invoiceEntryFlow,
        { portal: fixture.url, invoice: "INV-REF-1001", amount: "245.00" },
        { runId: "ref-inv-ts-1" },
      );
      expect(outcome).toMatchObject({ status: "completed" });
      if (outcome.status === "completed") {
        expect(outcome.result.confirmation).toContain("INV-REF-1001");
        expect(outcome.result.confirmation).not.toContain(SECRET);
      }
      expect(fixture.submissions).toHaveLength(1);
      expect(fixture.submissions[0]).toMatchObject({
        invoiceNumber: "INV-REF-1001",
        amount: "245.00",
        apiSecret: SECRET,
      });

      const executor = getExecutor(env.kernel.services);
      expect((await executor.eventSummary("ref-inv-ts-1")).model_calls).toBe(0);
      expect(JSON.stringify(await executor.events("ref-inv-ts-1"))).not.toContain(SECRET);
    } finally {
      await env.dispose();
      await fixture.close();
    }
  }, 60_000);
});
