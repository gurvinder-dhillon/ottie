// SPDX-License-Identifier: Apache-2.0
// Taskwright Excel activity pack plugin (PH1-T13, ADR-006 §4).
// Thin wrapper over `exceljs` (MIT) providing typed activities (`excel.*`) and direct flow helpers.

import { defineActivity, definePlugin, z } from "@taskwright/protocol";
import type { DefinedPlugin } from "@taskwright/protocol";
import {
  appendRows,
  listSheets,
  readFormulas,
  readRange,
  readSheet,
  setFormula,
  writeRange,
  writeSheet,
} from "./excel.js";

export * from "./excel.js";

const CellScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const FormulaCellSchema = z.object({
  formula: z.string().min(1),
  result: CellScalarSchema.optional(),
});
const CellInputSchema = z.union([CellScalarSchema, FormulaCellSchema]);
const CellOutputSchema = z.union([CellScalarSchema, z.object({ formula: z.string(), result: CellScalarSchema })]);
const SheetSelectorSchema = z.union([z.string().min(1), z.number().int().nonnegative()]).optional();

export const excelListSheets = defineActivity({
  id: "excel.list-sheets",
  description: "List worksheet names in an Excel (.xlsx) workbook",
  input: z.object({ filePath: z.string().min(1) }),
  output: z.object({ sheets: z.array(z.string()) }),
  async run({ filePath }) {
    return { sheets: await listSheets(filePath) };
  },
});

export const excelReadSheet = defineActivity({
  id: "excel.read-sheet",
  description: "Read a worksheet as header-keyed records or a 2D array of cells",
  input: z.object({
    filePath: z.string().min(1),
    sheet: SheetSelectorSchema,
    headers: z.boolean().optional(),
    includeFormulas: z.boolean().optional(),
  }),
  output: z.object({
    rows: z.union([z.array(z.record(z.string(), CellOutputSchema)), z.array(z.array(CellOutputSchema))]),
  }),
  async run({ filePath, sheet, headers, includeFormulas }) {
    if (headers === false) {
      const rows = await readSheet(filePath, {
        ...(sheet !== undefined ? { sheet } : {}),
        headers: false,
        ...(includeFormulas !== undefined ? { includeFormulas } : {}),
      });
      return { rows };
    }
    const rows = await readSheet(filePath, {
      ...(sheet !== undefined ? { sheet } : {}),
      headers: true,
      ...(includeFormulas !== undefined ? { includeFormulas } : {}),
    });
    return { rows };
  },
});

export const excelReadRange = defineActivity({
  id: "excel.read-range",
  description: "Read an A1-notation range (e.g. A1:D5) from an Excel worksheet",
  input: z.object({
    filePath: z.string().min(1),
    sheet: SheetSelectorSchema,
    range: z.string().min(1),
    includeFormulas: z.boolean().optional(),
  }),
  output: z.object({ rows: z.array(z.array(CellOutputSchema)) }),
  async run({ filePath, sheet, range, includeFormulas }) {
    const rows = await readRange(filePath, {
      ...(sheet !== undefined ? { sheet } : {}),
      range,
      ...(includeFormulas !== undefined ? { includeFormulas } : {}),
    });
    return { rows };
  },
});

export const excelWriteSheet = defineActivity({
  id: "excel.write-sheet",
  description: "Create or replace a worksheet in an Excel (.xlsx) workbook",
  input: z.object({
    filePath: z.string().min(1),
    sheet: z.string().min(1).optional(),
    headers: z.array(z.string()).optional(),
    rows: z.array(z.array(CellInputSchema)).optional(),
    records: z.array(z.record(z.string(), CellInputSchema)).optional(),
    parseFormulas: z.boolean().optional(),
  }),
  output: z.object({ sheet: z.string(), rowCount: z.number().int().nonnegative() }),
  async run({ filePath, sheet, headers, rows, records, parseFormulas }) {
    return writeSheet(filePath, {
      ...(sheet !== undefined ? { sheet } : {}),
      ...(headers !== undefined ? { headers } : {}),
      ...(rows !== undefined ? { rows } : {}),
      ...(records !== undefined ? { records } : {}),
      ...(parseFormulas !== undefined ? { parseFormulas } : {}),
    });
  },
});

export const excelWriteRange = defineActivity({
  id: "excel.write-range",
  description: "Write a 2D array starting at an A1 cell while preserving the rest of the workbook",
  input: z.object({
    filePath: z.string().min(1),
    sheet: SheetSelectorSchema,
    startCell: z.string().min(1),
    rows: z.array(z.array(CellInputSchema)),
    parseFormulas: z.boolean().optional(),
  }),
  output: z.object({ sheet: z.string(), cellsWritten: z.number().int().nonnegative() }),
  async run({ filePath, sheet, startCell, rows, parseFormulas }) {
    return writeRange(filePath, {
      ...(sheet !== undefined ? { sheet } : {}),
      startCell,
      rows,
      ...(parseFormulas !== undefined ? { parseFormulas } : {}),
    });
  },
});

export const excelAppendRows = defineActivity({
  id: "excel.append-rows",
  description: "Append rows to an existing worksheet in an Excel (.xlsx) workbook",
  input: z.object({
    filePath: z.string().min(1),
    sheet: SheetSelectorSchema,
    rows: z.array(z.array(CellInputSchema)),
    parseFormulas: z.boolean().optional(),
  }),
  output: z.object({
    sheet: z.string(),
    appended: z.number().int().nonnegative(),
    rowCount: z.number().int().nonnegative(),
  }),
  async run({ filePath, sheet, rows, parseFormulas }) {
    return appendRows(filePath, {
      ...(sheet !== undefined ? { sheet } : {}),
      rows,
      ...(parseFormulas !== undefined ? { parseFormulas } : {}),
    });
  },
});

export const excelReadFormulas = defineActivity({
  id: "excel.read-formulas",
  description: "List all formula cells (address, formula expression, cached result) in a worksheet",
  input: z.object({
    filePath: z.string().min(1),
    sheet: SheetSelectorSchema,
  }),
  output: z.object({
    formulas: z.array(
      z.object({
        address: z.string(),
        formula: z.string(),
        result: CellScalarSchema,
      }),
    ),
  }),
  async run({ filePath, sheet }) {
    return { formulas: await readFormulas(filePath, sheet !== undefined ? { sheet } : {}) };
  },
});

export const excelSetFormula = defineActivity({
  id: "excel.set-formula",
  description: "Set a formula (and optional cached result) on a single cell",
  input: z.object({
    filePath: z.string().min(1),
    sheet: SheetSelectorSchema,
    cell: z.string().min(1),
    formula: z.string().min(1),
    result: CellScalarSchema.optional(),
  }),
  output: z.object({ sheet: z.string(), address: z.string(), formula: z.string() }),
  async run({ filePath, sheet, cell, formula, result }) {
    return setFormula(filePath, {
      ...(sheet !== undefined ? { sheet } : {}),
      cell,
      formula,
      ...(result !== undefined ? { result } : {}),
    });
  },
});

export const excelActivities = [
  excelListSheets,
  excelReadSheet,
  excelReadRange,
  excelWriteSheet,
  excelWriteRange,
  excelAppendRows,
  excelReadFormulas,
  excelSetFormula,
] as const;

/** Standard plugin factory for configured loading (ADR-003, ADR-006 §4). */
export function createPlugin(): DefinedPlugin {
  return definePlugin({
    id: "pack-excel",
    version: "0.1.0",
    provides: {
      activities: [...excelActivities],
    },
  });
}

export default createPlugin();
