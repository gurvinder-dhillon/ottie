// SPDX-License-Identifier: Apache-2.0
// Reference automation #6 (TypeScript): customer-ticket-triage.

import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const QUEUE_HTML = `<!doctype html>
<html><body>
  <h1>Support Queue</h1>
  <input id="ticket-id" aria-label="Ticket ID" />
  <input id="assignee" aria-label="Assignee" />
  <button id="assign-btn" type="button">Assign Ticket</button>
  <div id="queue-status"></div>
  <pre id="open-tickets">[{"id":"TKT-10","priority":"high"},{"id":"TKT-11","priority":"low"},{"id":"TKT-12","priority":"high"}]</pre>
  <script>
    const assigned = [];
    document.getElementById('assign-btn').addEventListener('click', () => {
      const id = document.getElementById('ticket-id').value;
      const who = document.getElementById('assignee').value;
      assigned.push(id + '->' + who);
      document.getElementById('queue-status').textContent = assigned.join(',');
    });
  </script>
</body></html>`;

export const ticketTriageFlow = workflow({
  id: "ref.customer-ticket-triage",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), onCall: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const highPriority = await ctx.step(
      "read-queue",
      async () => {
        const tickets = JSON.parse(await page.locator("id=open-tickets").textContent()) as Array<{
          id: string;
          priority: string;
        }>;
        return tickets.filter((t) => t.priority === "high").map((t) => t.id);
      },
      { readOnly: true },
    );

    const assigned: string[] = [];
    for (const ticketId of highPriority) {
      const status = await ctx.step(`assign-${ticketId}`, async () => {
        await page.locator("id=ticket-id").fill(ticketId);
        await page.locator("id=assignee").fill(input.onCall);
        await page.locator("role=button[name='Assign Ticket']").click();
        const el = page.locator("id=queue-status");
        await el.waitFor({ hasText: `${ticketId}->${input.onCall}` });
        return el.textContent();
      });
      assigned.push(ticketId);
      void status;
    }
    return { assigned };
  },
});

describe("reference/customer-ticket-triage (TS)", () => {
  it("assigns only high-priority tickets with zero model calls", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(QUEUE_HTML);
    });
    const env = await createReferenceEnv("customer-ticket-triage");
    try {
      const outcome = await env.runtime.run(
        ticketTriageFlow,
        { portal: portal.url, onCall: "tier2-oncall" },
        { runId: "ref-triage-ts-1" },
      );
      expect(outcome).toMatchObject({ status: "completed", result: { assigned: ["TKT-10", "TKT-12"] } });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-triage-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
