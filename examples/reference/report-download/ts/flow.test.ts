// SPDX-License-Identifier: Apache-2.0
// Reference automation #2 (TypeScript): report-download (export & parse monthly CSV report).

import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const REPORT_HTML = `<!doctype html>
<html><body>
  <h1>Finance Reports</h1>
  <label for="month">Month</label>
  <input id="month" type="text" aria-label="Month" />
  <button id="export-btn" type="button">Generate Report</button>
  <div id="export-status"></div>
  <pre id="csv-preview"></pre>
  <script>
    document.getElementById('export-btn').addEventListener('click', async () => {
      const month = document.getElementById('month').value;
      const res = await fetch('/reports/' + encodeURIComponent(month) + '.csv');
      const text = await res.text();
      document.getElementById('csv-preview').textContent = text;
      document.getElementById('export-status').textContent = 'Ready: ' + month;
    });
  </script>
</body></html>`;

const CSV_DATA = "dept,revenue\nengineering,12000\nsales,18500\nsupport,4500\n";

export const reportDownloadFlow = workflow({
  id: "ref.report-download",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), month: z.string().min(1) }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const csvText = await ctx.step(
      "export-report",
      async () => {
        await page.locator("id=month").fill(input.month);
        await page.locator("role=button[name='Generate Report']").click();
        await page.locator("id=export-status").waitFor({ hasText: `Ready: ${input.month}` });
        return page.locator("id=csv-preview").textContent();
      },
      { readOnly: true },
    );

    return ctx.step(
      "parse-report",
      () => {
        const lines = csvText.trim().split(/\s+/).slice(1);
        const total = lines.reduce((sum, line) => sum + Number(line.split(",")[1] ?? 0), 0);
        return { month: input.month, rows: lines.length, totalRevenue: total };
      },
      { readOnly: true },
    );
  },
});

describe("reference/report-download (TS)", () => {
  it("generates, reads, and sums a monthly CSV report with zero model calls", async () => {
    const portal = await startLocalPortal((req, res) => {
      if (req.url === "/reports/2026-04.csv") {
        res.writeHead(200, { "content-type": "text/csv" });
        res.end(CSV_DATA);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(REPORT_HTML);
    });
    const env = await createReferenceEnv("report-download");
    try {
      const outcome = await env.runtime.run(
        reportDownloadFlow,
        { portal: portal.url, month: "2026-04" },
        { runId: "ref-report-ts-1" },
      );
      expect(outcome).toMatchObject({
        status: "completed",
        result: { month: "2026-04", rows: 3, totalRevenue: 35000 },
      });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-report-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
