// SPDX-License-Identifier: Apache-2.0
// Reference automation #10 (TypeScript): paginated audit-log-archive with SHA-256 verification.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const AUDIT_HTML = `<!doctype html>
<html><body>
  <h1>Audit Logs</h1>
  <div id="page-num">Page 1 of 3</div>
  <pre id="page-rows">["evt-1","evt-2"]</pre>
  <button id="next-page" type="button">Next Page</button>
  <script>
    const PAGES = [["evt-1","evt-2"],["evt-3","evt-4"],["evt-5"]];
    let idx = 0;
    document.getElementById('next-page').addEventListener('click', () => {
      if (idx < PAGES.length - 1) {
        idx += 1;
        document.getElementById('page-num').textContent = 'Page ' + (idx + 1) + ' of ' + PAGES.length;
        document.getElementById('page-rows').textContent = JSON.stringify(PAGES[idx]);
      }
    });
  </script>
</body></html>`;

export const auditLogArchiveFlow = workflow({
  id: "ref.audit-log-archive",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), totalPages: z.number().int().positive() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const collected: string[] = [];
    for (let p = 1; p <= input.totalPages; p += 1) {
      const rows = await ctx.step(
        `read-page-${p}`,
        async () => {
          await page.locator("id=page-num").waitFor({ hasText: `Page ${p} of ${input.totalPages}` });
          const entries = JSON.parse(await page.locator("id=page-rows").textContent()) as string[];
          if (p < input.totalPages) {
            await page.locator("role=button[name='Next Page']").click();
          }
          return entries;
        },
        { readOnly: true },
      );
      collected.push(...rows);
    }
    const sha256 = createHash("sha256").update(collected.join("\n")).digest("hex");
    return { count: collected.length, entries: collected, sha256 };
  },
});

describe("reference/audit-log-archive (TS)", () => {
  it("extracts all 3 pages of audit logs and computes deterministic SHA-256", async () => {
    const portal = await startLocalPortal((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(AUDIT_HTML);
    });
    const env = await createReferenceEnv("audit-log-archive");
    try {
      const expectedHash = createHash("sha256").update("evt-1\nevt-2\nevt-3\nevt-4\nevt-5").digest("hex");
      const outcome = await env.runtime.run(
        auditLogArchiveFlow,
        { portal: portal.url, totalPages: 3 },
        { runId: "ref-audit-ts-1" },
      );
      expect(outcome).toMatchObject({
        status: "completed",
        result: { count: 5, entries: ["evt-1", "evt-2", "evt-3", "evt-4", "evt-5"], sha256: expectedHash },
      });
      expect((await getExecutor(env.kernel.services).eventSummary("ref-audit-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
