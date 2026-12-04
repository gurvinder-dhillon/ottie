// SPDX-License-Identifier: Apache-2.0
// Reference automation #8 (TypeScript): inventory-restock-alert.

import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const INVENTORY_HTML = `<!doctype html>
<html><body>
  <h1>Warehouse Inventory</h1>
  <pre id="stock-json">[{"sku":"BOLT-8","qty":4,"min":10},{"sku":"NUT-8","qty":50,"min":10},{"sku":"WASHER-8","qty":2,"min":15}]</pre>
  <input id="restock-sku" aria-label="SKU" />
  <input id="restock-qty" aria-label="Quantity" />
  <button id="order-btn" type="button">Submit Restock</button>
  <div id="order-log"></div>
  <script>
    const orders = [];
    document.getElementById('order-btn').addEventListener('click', () => {
      const sku = document.getElementById('restock-sku').value;
      const qty = document.getElementById('restock-qty').value;
      orders.push(sku + ':' + qty);
      document.getElementById('order-log').textContent = orders.join(',');
    });
  </script>
</body></html>`;

export const inventoryRestockFlow = workflow({
  id: "ref.inventory-restock-alert",
  version: "1.0.0",
  input: z.object({ portal: z.string().url() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const lowStock = await ctx.step(
      "scan-stock",
      async () => {
        const items = JSON.parse(await page.locator("id=stock-json").textContent()) as Array<{
          sku: string;
          qty: number;
          min: number;
        }>;
        return items.filter((i) => i.qty < i.min).map((i) => ({ sku: i.sku, orderQty: i.min * 2 - i.qty }));
      },
      { readOnly: true },
    );

    for (const item of lowStock) {
      await ctx.step(`restock-${item.sku}`, async () => {
        await page.locator("id=restock-sku").fill(item.sku);
        await page.locator("id=restock-qty").fill(String(item.orderQty));
        await page.locator("role=button[name='Submit Restock']").click();
        await page.locator("id=order-log").waitFor({ hasText: `${item.sku}:${item.orderQty}` });
        return true;
      });
    }
    return { ordered: lowStock };
  },
});

describe("reference/inventory-restock-alert (TS)", () => {
  it("submits restock orders for low-stock SKUs with zero model calls", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(INVENTORY_HTML);
    });
    const env = await createReferenceEnv("inventory-restock-alert");
    try {
      const outcome = await env.runtime.run(inventoryRestockFlow, { portal: portal.url }, { runId: "ref-stock-ts-1" });
      expect(outcome).toMatchObject({
        status: "completed",
        result: {
          ordered: [
            { sku: "BOLT-8", orderQty: 16 },
            { sku: "WASHER-8", orderQty: 28 },
          ],
        },
      });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-stock-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
