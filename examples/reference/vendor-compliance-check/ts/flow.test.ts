// SPDX-License-Identifier: Apache-2.0
// Reference automation #7 (TypeScript): vendor-compliance-check.

import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const REGISTRY_HTML = `<!doctype html>
<html><body>
  <h1>Vendor Registry</h1>
  <input id="vendor-tax-id" aria-label="Vendor Tax ID" />
  <button id="lookup-btn" type="button">Check Status</button>
  <div id="lookup-result"></div>
  <script>
    const DB = { "TAX-100": "ACTIVE", "TAX-200": "EXPIRED", "TAX-300": "ACTIVE" };
    document.getElementById('lookup-btn').addEventListener('click', () => {
      const id = document.getElementById('vendor-tax-id').value;
      document.getElementById('lookup-result').textContent = id + ':' + (DB[id] || 'UNKNOWN');
    });
  </script>
</body></html>`;

export const vendorComplianceFlow = workflow({
  id: "ref.vendor-compliance-check",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), taxIds: z.array(z.string()) }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const statuses: Record<string, string> = {};
    for (const taxId of input.taxIds) {
      statuses[taxId] = await ctx.step(
        `lookup-${taxId}`,
        async () => {
          await page.locator("id=vendor-tax-id").fill(taxId);
          await page.locator("role=button[name='Check Status']").click();
          const res = page.locator("id=lookup-result");
          await res.waitFor({ hasText: `${taxId}:` });
          return (await res.textContent()).split(":")[1] ?? "UNKNOWN";
        },
        { readOnly: true },
      );
    }
    const nonCompliant = Object.entries(statuses)
      .filter(([, s]) => s !== "ACTIVE")
      .map(([id]) => id);
    return { statuses, nonCompliant };
  },
});

describe("reference/vendor-compliance-check (TS)", () => {
  it("checks vendor compliance statuses and flags non-compliant vendors", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(REGISTRY_HTML);
    });
    const env = await createReferenceEnv("vendor-compliance-check");
    try {
      const outcome = await env.runtime.run(
        vendorComplianceFlow,
        { portal: portal.url, taxIds: ["TAX-100", "TAX-200", "TAX-300"] },
        { runId: "ref-vendor-ts-1" },
      );
      expect(outcome).toMatchObject({
        status: "completed",
        result: {
          statuses: { "TAX-100": "ACTIVE", "TAX-200": "EXPIRED", "TAX-300": "ACTIVE" },
          nonCompliant: ["TAX-200"],
        },
      });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-vendor-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
