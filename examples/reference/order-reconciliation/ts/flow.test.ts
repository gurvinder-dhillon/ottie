// SPDX-License-Identifier: Apache-2.0
// Reference automation #5 (TypeScript): reconcile web portal orders against an Excel ledger (@taskwright/pack-excel).

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { readSheet, writeSheet } from "@taskwright/pack-excel";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const ORDERS_HTML = `<!doctype html>
<html><body>
  <h1>Order Dashboard</h1>
  <pre id="orders-json">[{"id":"ORD-1","total":100},{"id":"ORD-2","total":250},{"id":"ORD-3","total":75}]</pre>
</body></html>`;

export const orderReconciliationFlow = workflow({
  id: "ref.order-reconciliation",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), ledgerPath: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const portalOrders = await ctx.step(
      "read-portal-orders",
      async () => JSON.parse(await page.locator("id=orders-json").textContent()) as Array<{ id: string; total: number }>,
      { readOnly: true },
    );

    return ctx.step(
      "reconcile-ledger",
      async () => {
        const ledgerRows = await readSheet(input.ledgerPath, { sheet: "Orders" });
        const ledgerById = new Map(ledgerRows.map((r) => [String(r["OrderId"]), Number(r["Total"])]));
        const mismatches: string[] = [];
        let matched = 0;
        for (const order of portalOrders) {
          if (ledgerById.get(order.id) === order.total) matched += 1;
          else mismatches.push(order.id);
        }
        return { matched, mismatches };
      },
      { readOnly: true },
    );
  },
});

describe("reference/order-reconciliation (TS)", () => {
  it("reconciles portal orders against an .xlsx ledger and flags mismatches", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(ORDERS_HTML);
    });
    const env = await createReferenceEnv("order-reconciliation");
    try {
      const ledgerPath = join(env.dir, "ledger.xlsx");
      await writeSheet(ledgerPath, {
        sheet: "Orders",
        headers: ["OrderId", "Total"],
        rows: [
          ["ORD-1", 100],
          ["ORD-2", 240], // intentional mismatch vs portal 250
          ["ORD-3", 75],
        ],
      });

      const outcome = await env.runtime.run(
        orderReconciliationFlow,
        { portal: portal.url, ledgerPath },
        { runId: "ref-recon-ts-1" },
      );
      expect(outcome).toMatchObject({
        status: "completed",
        result: { matched: 2, mismatches: ["ORD-2"] },
      });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-recon-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
