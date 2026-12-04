import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { buildTextPdfFixture, createPlugin as liteparsePlugin } from "@taskwright/documents-liteparse";
import { journalExecutorPlugin } from "@taskwright/journal";
import {
  DOCUMENTS_CONTRACT_VERSION,
  DOCUMENTS_SERVICE,
  assertDocumentCloudPolicy,
  definePlugin,
  defineService,
} from "@taskwright/protocol";
import type { DocumentParseRequest, DocumentParseResult } from "@taskwright/protocol";
import { createRuntime, workflow, z } from "@taskwright/sdk";
import type { Json } from "@taskwright/sdk";
import { createPlugin as documentsPackPlugin } from "./index.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-pack-docs-"));
  dirs.push(dir);
  return dir;
}

describe("@taskwright/pack-documents (PH1-T14)", () => {
  it("runs pdf.parse, pdf.toMarkdown, pdf.needsOcr, and pdf.screenshot through a flow and swaps providers with zero flow changes", async () => {
    const dir = makeDir();
    const pdfPath = join(dir, "invoice.pdf");
    writeFileSync(pdfPath, buildTextPdfFixture([["INVOICE INV-PACK-77", "Amount: 500.00"]]));

    // Flow uses only `pdf.*` activities and is completely agnostic to which `documents` provider is loaded.
    const createFlow = (kernel: TaskwrightKernel) =>
      workflow({
        id: "docs.invoice-pipeline",
        input: z.object({ pdfPath: z.string(), allowCloud: z.boolean().optional() }),
        async run(ctx, input) {
          const policy = input.allowCloud !== undefined ? { allowCloud: input.allowCloud } : undefined;
          const complexity = await ctx.step(
            "check-ocr",
            () =>
              kernel.activities.run<{ needsOcr: boolean }>("pdf.needsOcr", {
                path: input.pdfPath,
                ...(policy ? { policy } : {}),
              }),
            { readOnly: true },
          );
          const parsed = await ctx.step(
            "parse-pdf",
            () =>
              kernel.activities.run<{ text: string; provider: string; totalPages: number }>("pdf.parse", {
                path: input.pdfPath,
                ocr: false,
                ...(policy ? { policy } : {}),
              }),
            { readOnly: true },
          );
          const md = await ctx.step(
            "to-markdown",
            () =>
              kernel.activities.run<{ markdown: string; provider: string }>("pdf.toMarkdown", {
                path: input.pdfPath,
                ocr: false,
                ...(policy ? { policy } : {}),
              }),
            { readOnly: true },
          );
          const shots = await ctx.step(
            "screenshot-page",
            () =>
              kernel.activities.run<{ screenshots: Array<{ pageNum: number; pngBase64: string }> }>("pdf.screenshot", {
                path: input.pdfPath,
                pages: [1],
                ...(policy ? { policy } : {}),
              }),
            { readOnly: true },
          );
          return {
            needsOcr: complexity.needsOcr,
            provider: parsed.provider,
            text: parsed.text,
            markdown: md.markdown,
            shotCount: shots.screenshots.length,
          } satisfies Record<string, Json>;
        },
      });

    // 1. Run with default LiteParse provider.
    const kernel = new TaskwrightKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    await kernel.registerPlugin(liteparsePlugin());
    await kernel.registerPlugin(documentsPackPlugin());

    try {
      const flow = createFlow(kernel);
      const outcome1 = await createRuntime({ kernel }).run(flow, { pdfPath }, { runId: "docs-run-liteparse" });
      expect(outcome1).toMatchObject({
        status: "completed",
        result: {
          provider: "documents-liteparse",
          shotCount: 1,
        },
      });
      if (outcome1.status === "completed") {
        expect(String(outcome1.result["text"])).toContain("INV-PACK-77");
        expect(String(outcome1.result["markdown"])).toContain("INV-PACK-77");
      }

      // 2. Replace `documents` with a second (stub) provider and run the EXACT same flow unchanged.
      const stubPlugin = definePlugin({
        id: "documents-stub-cloud",
        replaces: [DOCUMENTS_SERVICE],
        provides: {
          services: [
            defineService(DOCUMENTS_SERVICE, DOCUMENTS_CONTRACT_VERSION, {
              async parse(req: DocumentParseRequest): Promise<DocumentParseResult> {
                assertDocumentCloudPolicy(true, req.policy);
                return {
                  totalPages: 1,
                  text: "STUB PARSED INV-PACK-77",
                  markdown: "# STUB PARSED INV-PACK-77",
                  pages: [
                    {
                      pageNum: 1,
                      width: 612,
                      height: 792,
                      text: "STUB PARSED INV-PACK-77",
                      markdown: "# STUB PARSED INV-PACK-77",
                      textItems: [],
                      tables: [],
                    },
                  ],
                  provider: "documents-stub-cloud",
                };
              },
              async screenshot(req) {
                assertDocumentCloudPolicy(true, req.policy);
                return [{ pageNum: 1, width: 100, height: 100, pngBase64: "iVBORw0KGgo=" }];
              },
              async checkComplexity(req) {
                assertDocumentCloudPolicy(true, req.policy);
                return {
                  needsOcr: false,
                  pages: [
                    {
                      pageNumber: 1,
                      needsOcr: false,
                      reasons: [],
                      textLength: 24,
                      textCoverage: 0.5,
                      fullPageImage: false,
                      isGarbled: false,
                    },
                  ],
                };
              },
            }),
          ],
        },
      });

      await kernel.registerPlugin(stubPlugin);

      // Cloud stub MUST be rejected by default when policy does not allow documents to leave the machine.
      const blockedOutcome = await createRuntime({ kernel }).run(flow, { pdfPath }, { runId: "docs-run-cloud-denied" });
      expect(blockedOutcome).toMatchObject({ status: "failed" });
      if (blockedOutcome.status === "failed") {
        expect(blockedOutcome.error).toMatch(/blocked by policy/i);
      }

      // When policy explicitly opts in (`allowCloud: true`), the exact same flow completes on the swapped provider.
      const allowedOutcome = await createRuntime({ kernel }).run(
        flow,
        { pdfPath, allowCloud: true },
        { runId: "docs-run-cloud-allowed" },
      );
      expect(allowedOutcome).toMatchObject({
        status: "completed",
        result: {
          provider: "documents-stub-cloud",
          markdown: "# STUB PARSED INV-PACK-77",
          shotCount: 1,
        },
      });
    } finally {
      await kernel.dispose();
    }
  }, 60_000);
});
