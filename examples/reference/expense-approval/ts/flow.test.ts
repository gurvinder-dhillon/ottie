// SPDX-License-Identifier: Apache-2.0
// Reference automation #4 (TypeScript): expense-approval with threshold check and durable pause/resume.

import { describe, expect, it } from "vitest";
import { PauseRequestError, getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const EXPENSE_HTML = `<!doctype html>
<html><body>
  <h1>Expense Portal</h1>
  <input id="claim-id" aria-label="Claim ID" />
  <input id="claim-amount" aria-label="Claim Amount" />
  <input id="approver-code" aria-label="Approver Code" />
  <button id="submit-claim" type="button">Submit Expense</button>
  <div id="claim-status"></div>
  <script>
    document.getElementById('submit-claim').addEventListener('click', () => {
      const id = document.getElementById('claim-id').value;
      const code = document.getElementById('approver-code').value;
      document.getElementById('claim-status').textContent = 'Approved ' + id + ' (' + code + ')';
    });
  </script>
</body></html>`;

export const expenseApprovalFlow = workflow({
  id: "ref.expense-approval",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), claimId: z.string(), amount: z.number() }),
  async run(ctx, input) {
    const approvalCode = await ctx.step("manager-approval", () => {
      if (input.amount > 500) {
        throw new PauseRequestError(`manager approval required for $${input.amount}`);
      }
      return "AUTO-OK";
    });
    const page = await ctx.web.open(input.portal);
    return ctx.step("submit-expense", async () => {
      await page.locator("id=claim-id").fill(input.claimId);
      await page.locator("id=claim-amount").fill(String(input.amount));
      await page.locator("id=approver-code").fill(approvalCode);
      await page.locator("role=button[name='Submit Expense']").click();
      const status = page.locator("id=claim-status");
      await status.waitFor({ hasText: input.claimId });
      return { status: await status.textContent(), approvalCode };
    });
  },
});

describe("reference/expense-approval (TS)", () => {
  it("pauses for manager approval above $500 and completes after resolution", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(EXPENSE_HTML);
    });
    const env = await createReferenceEnv("expense-approval");
    try {
      const input = { portal: portal.url, claimId: "EXP-901", amount: 750 };
      const paused = await env.runtime.run(expenseApprovalFlow, input, { runId: "ref-exp-ts-1" });
      expect(paused).toMatchObject({ status: "paused", step: "manager-approval" });

      await getExecutor(env.kernel.services).resolvePause("ref-exp-ts-1", {
        step: "manager-approval",
        result: "MGR-42",
      });

      const done = await env.runtime.run(expenseApprovalFlow, input, { runId: "ref-exp-ts-1" });
      expect(done).toMatchObject({
        status: "completed",
        result: { status: "Approved EXP-901 (MGR-42)", approvalCode: "MGR-42" },
      });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-exp-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
