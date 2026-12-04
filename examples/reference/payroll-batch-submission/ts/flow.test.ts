// SPDX-License-Identifier: Apache-2.0
// Reference automation #9 (TypeScript): payroll-batch-submission with idempotencyKey.

import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const PAYROLL_HTML = `<!doctype html>
<html><body>
  <h1>Payroll Portal</h1>
  <input id="batch-id" aria-label="Batch ID" />
  <input id="idem-key" aria-label="Idempotency Key" />
  <input id="batch-total" aria-label="Batch Total" />
  <button id="run-payroll" type="button">Submit Payroll</button>
  <div id="payroll-status"></div>
  <script>
    const seen = new Set();
    document.getElementById('run-payroll').addEventListener('click', () => {
      const batch = document.getElementById('batch-id').value;
      const key = document.getElementById('idem-key').value;
      const total = document.getElementById('batch-total').value;
      const dup = seen.has(key);
      seen.add(key);
      document.getElementById('payroll-status').textContent = (dup ? 'DEDUP ' : 'PAID ') + batch + ':' + total;
    });
  </script>
</body></html>`;

export const payrollBatchFlow = workflow({
  id: "ref.payroll-batch-submission",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), batchId: z.string(), total: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "submit-batch",
      async (step) => {
        await page.locator("id=batch-id").fill(input.batchId);
        await page.locator("id=idem-key").fill(step.idempotencyKey ?? input.batchId);
        await page.locator("id=batch-total").fill(input.total);
        await page.locator("role=button[name='Submit Payroll']").click();
        const status = page.locator("id=payroll-status");
        await status.waitFor({ hasText: input.batchId });
        return { receipt: await status.textContent() };
      },
      { idempotencyKey: `payroll-${input.batchId}` },
    );
  },
});

describe("reference/payroll-batch-submission (TS)", () => {
  it("submits payroll with idempotency key and replays cleanly on resume", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(PAYROLL_HTML);
    });
    const env = await createReferenceEnv("payroll-batch-submission");
    try {
      const input = { portal: portal.url, batchId: "PAY-2026-04", total: "48200.00" };
      const outcome = await env.runtime.run(payrollBatchFlow, input, { runId: "ref-pay-ts-1" });
      const replay = await env.runtime.run(payrollBatchFlow, input, { runId: "ref-pay-ts-1" });
      expect(outcome).toMatchObject({ status: "completed", result: { receipt: "PAID PAY-2026-04:48200.00" } });
      expect(replay).toMatchObject({ status: "completed", resumed: true });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-pay-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
