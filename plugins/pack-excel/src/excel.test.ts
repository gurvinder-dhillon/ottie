import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin } from "@taskwright/journal";
import { createRuntime, workflow, z } from "@taskwright/sdk";
import {
  appendRows,
  createPlugin,
  listSheets,
  parseCellAddress,
  parseRangeAddress,
  readFormulas,
  readRange,
  readSheet,
  setFormula,
  writeRange,
  writeSheet,
} from "./index.js";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures", "invoices.xlsx");

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taskwright-excel-"));
  dirs.push(dir);
  return dir;
}

describe("@taskwright/pack-excel (PH1-T13)", () => {
  it("reads sheets, ranges, and formulas from the committed invoices.xlsx fixture", async () => {
    expect(await listSheets(FIXTURE)).toEqual(["Invoices", "Metadata"]);

    const records = await readSheet(FIXTURE, { sheet: "Invoices" });
    expect(records).toEqual([
      { SKU: "WIDGET-A", Qty: 3, UnitPrice: 12.5, LineTotal: 37.5 },
      { SKU: "GADGET-B", Qty: 2, UnitPrice: 20, LineTotal: 40 },
      { SKU: "SERVICE-C", Qty: 1, UnitPrice: 100, LineTotal: 100 },
      { SKU: "TOTAL", Qty: null, UnitPrice: null, LineTotal: 177.5 },
    ]);

    const metaByIndex = await readSheet(FIXTURE, { sheet: 1 });
    expect(metaByIndex).toEqual([
      { Key: "Vendor", Value: "Acme Corp" },
      { Key: "Currency", Value: "USD" },
      { Key: "Approved", Value: true },
    ]);

    const rawMatrix = await readSheet(FIXTURE, { sheet: "Invoices", headers: false, includeFormulas: true });
    expect(rawMatrix[0]).toEqual(["SKU", "Qty", "UnitPrice", "LineTotal"]);
    expect(rawMatrix[4]).toEqual(["TOTAL", null, null, { formula: "SUM(D2:D4)", result: 177.5 }]);

    const range = await readRange(FIXTURE, { sheet: "Invoices", range: "A2:D3" });
    expect(range).toEqual([
      ["WIDGET-A", 3, 12.5, 37.5],
      ["GADGET-B", 2, 20, 40],
    ]);

    const singleFormula = await readRange(FIXTURE, {
      sheet: "Invoices",
      range: "D5",
      includeFormulas: true,
    });
    expect(singleFormula).toEqual([[{ formula: "SUM(D2:D4)", result: 177.5 }]]);

    const formulas = await readFormulas(FIXTURE, { sheet: "Invoices" });
    expect(formulas).toEqual([
      { address: "D2", formula: "B2*C2", result: 37.5 },
      { address: "D3", formula: "B3*C3", result: 40 },
      { address: "D4", formula: "B4*C4", result: 100 },
      { address: "D5", formula: "SUM(D2:D4)", result: 177.5 },
    ]);
  });

  it("writes new workbooks from records and rows, including formulas", async () => {
    const dir = makeDir();
    const outPath = join(dir, "nested", "budget.xlsx");

    const written = await writeSheet(outPath, {
      sheet: "Budget",
      headers: ["Dept", "Q1", "Q2", "Total"],
      records: [
        { Dept: "Eng", Q1: 100, Q2: 120, Total: { formula: "=B2+C2", result: 220 } },
        { Dept: "Ops", Q1: 50, Q2: 60, Total: "=B3+C3" },
      ],
      parseFormulas: true,
    });
    expect(written).toEqual({ sheet: "Budget", rowCount: 3 });

    const formulas = await readFormulas(outPath, { sheet: "Budget" });
    expect(formulas).toEqual([
      { address: "D2", formula: "B2+C2", result: 220 },
      { address: "D3", formula: "B3+C3", result: null },
    ]);

    const rows = await readSheet(outPath, { sheet: "Budget" });
    expect(rows).toEqual([
      { Dept: "Eng", Q1: 100, Q2: 120, Total: 220 },
      { Dept: "Ops", Q1: 50, Q2: 60, Total: null },
    ]);
  });

  it("updates ranges, appends rows, and sets formulas while preserving other sheets", async () => {
    const dir = makeDir();
    const workCopy = join(dir, "invoices-copy.xlsx");
    copyFileSync(FIXTURE, workCopy);

    const updated = await writeRange(workCopy, {
      sheet: "Invoices",
      startCell: "B2",
      rows: [[5, 12.5, { formula: "B2*C2", result: 62.5 }]],
    });
    expect(updated).toEqual({ sheet: "Invoices", cellsWritten: 3 });

    const appended = await appendRows(workCopy, {
      sheet: "Metadata",
      rows: [["ReviewedBy", "finance-bot"]],
    });
    expect(appended).toEqual({ sheet: "Metadata", appended: 1, rowCount: 5 });

    const formulaSet = await setFormula(workCopy, {
      sheet: "Invoices",
      cell: "D5",
      formula: "=SUM(D2:D4)",
      result: 202.5,
    });
    expect(formulaSet).toEqual({ sheet: "Invoices", address: "D5", formula: "SUM(D2:D4)" });

    expect(await readRange(workCopy, { sheet: "Invoices", range: "A2:D2" })).toEqual([["WIDGET-A", 5, 12.5, 62.5]]);
    expect(await readRange(workCopy, { sheet: "Invoices", range: "D5", includeFormulas: true })).toEqual([
      [{ formula: "SUM(D2:D4)", result: 202.5 }],
    ]);
    // Untouched rows in Metadata are still intact alongside the appended row.
    expect(await readSheet(workCopy, { sheet: "Metadata" })).toEqual([
      { Key: "Vendor", Value: "Acme Corp" },
      { Key: "Currency", Value: "USD" },
      { Key: "Approved", Value: true },
      { Key: "ReviewedBy", Value: "finance-bot" },
    ]);
  });

  it("runs as a Taskwright activity pack inside a durable workflow with zero model calls", async () => {
    const dir = makeDir();
    const outPath = join(dir, "summary.xlsx");
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
      await kernel.registerPlugin(createPlugin());

      const runtime = createRuntime({ kernel, project: "finance", environment: "test" });
      const reconcileFlow = workflow({
        id: "finance.reconcile-invoices",
        version: "1.0.0",
        input: z.object({ source: z.string(), destination: z.string() }),
        async run(ctx, input) {
          const sheets = await ctx.step(
            "list-sheets",
            () =>
              kernel.activities.run<{ sheets: string[] }>("excel.list-sheets", {
                filePath: input.source,
              }),
            { readOnly: true },
          );
          const formulas = await ctx.step(
            "read-formulas",
            () =>
              kernel.activities.run<{
                formulas: Array<{ address: string; formula: string; result: string | number | boolean | null }>;
              }>("excel.read-formulas", { filePath: input.source, sheet: "Invoices" }),
            { readOnly: true },
          );
          const totalEntry = formulas.formulas.find((f) => f.address === "D5");
          await ctx.step("write-summary", () =>
            kernel.activities.run<{ sheet: string; rowCount: number }>("excel.write-sheet", {
              filePath: input.destination,
              sheet: "Report",
              headers: ["Metric", "Value"],
              rows: [
                ["SheetCount", sheets.sheets.length],
                ["InvoiceTotal", { formula: "177.5", result: totalEntry?.result ?? null }],
              ],
            }),
          );
          return { sheetCount: sheets.sheets.length, total: totalEntry?.result ?? null };
        },
      });

      const outcome = await runtime.run(
        reconcileFlow,
        { source: FIXTURE, destination: outPath },
        { runId: "excel-run-1" },
      );
      expect(outcome).toMatchObject({
        status: "completed",
        result: { sheetCount: 2, total: 177.5 },
      });
      const summary = await getExecutor(kernel.services).eventSummary("excel-run-1");
      expect(summary.model_calls).toBe(0);

      const written = await readSheet(outPath, { sheet: "Report" });
      expect(written).toEqual([
        { Metric: "SheetCount", Value: 2 },
        { Metric: "InvoiceTotal", Value: 177.5 },
      ]);
    } finally {
      await kernel.dispose();
    }
  });

  it("validates addresses, ranges, missing files/sheets, and conflicting options", async () => {
    expect(parseCellAddress("AA12")).toEqual({ col: 27, row: 12 });
    expect(parseRangeAddress("$b$2:$c$4")).toEqual({ start: { col: 2, row: 2 }, end: { col: 3, row: 4 } });

    expect(() => parseCellAddress("Z0")).toThrow(/invalid A1 cell address/);
    expect(() => parseRangeAddress("D5:A1")).toThrow(/top-left/);
    expect(() => parseRangeAddress("A1:B2:C3")).toThrow(/invalid A1 range/);

    await expect(listSheets("/nonexistent/path/book.xlsx")).rejects.toThrow(/not found/);
    await expect(readSheet(FIXTURE, { sheet: "Missing" })).rejects.toThrow(/not found/);
    await expect(readSheet(FIXTURE, { sheet: 99 })).rejects.toThrow(/out of range/);
    await expect(writeSheet(join(makeDir(), "bad.xlsx"), { rows: [["a"]], records: [{ a: 1 }] })).rejects.toThrow(
      /not both/,
    );
  });
});
