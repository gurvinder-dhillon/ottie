// SPDX-License-Identifier: Apache-2.0
// Thin wrapper around `exceljs` (MIT) for reading and writing `.xlsx` spreadsheets in Taskwright flows (PH1-T13).
// Every returned value is plain JSON so results can be journaled directly inside `ctx.step(...)` (ADR-004).

import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import ExcelJS from "exceljs";

/** A plain JSON scalar cell value. */
export type CellScalar = string | number | boolean | null;

/** A formula cell with its expression (without leading `=`) and optional cached value. */
export interface FormulaCell {
  readonly formula: string;
  readonly result?: CellScalar | undefined;
}

/** Input accepted when writing a cell. */
export type CellInput = CellScalar | FormulaCell;

/** Output returned when reading a cell with `includeFormulas: true`. */
export type CellOutput = CellScalar | { readonly formula: string; readonly result: CellScalar };

export interface FormulaEntry {
  readonly address: string;
  readonly formula: string;
  readonly result: CellScalar;
}

export interface SheetSelector {
  /** Worksheet name or 0-based index. Defaults to the first worksheet. */
  readonly sheet?: string | number;
}

export interface ReadSheetOptions extends SheetSelector {
  /** When true (default), uses the first row as object keys and returns records. When false, returns a 2D array. */
  readonly headers?: boolean;
  /** When true, formula cells return `{ formula, result }` instead of only the cached scalar result. */
  readonly includeFormulas?: boolean;
}

export interface ReadRangeOptions extends SheetSelector {
  /** A1 notation range (e.g. `"A1:D5"`) or single cell (e.g. `"C2"`). */
  readonly range: string;
  /** When true, formula cells return `{ formula, result }` instead of only the cached scalar result. */
  readonly includeFormulas?: boolean;
}

export interface WriteSheetOptions {
  /** Worksheet name (default `"Sheet1"`). Replaces an existing sheet with the same name if present. */
  readonly sheet?: string;
  /** Optional header row written as row 1 (also controls column order when `records` is provided). */
  readonly headers?: readonly string[];
  /** 2D array of rows to write. Mutually exclusive with `records`. */
  readonly rows?: ReadonlyArray<readonly CellInput[]>;
  /** Array of header-keyed objects to write. Mutually exclusive with `rows`. */
  readonly records?: ReadonlyArray<Record<string, CellInput>>;
  /** When true, string cells starting with `=` (e.g. `"=SUM(B2:B4)"`) are written as formulas. */
  readonly parseFormulas?: boolean;
}

export interface WriteRangeOptions extends SheetSelector {
  /** Top-left A1 cell address (e.g. `"B2"`) or A1 range (e.g. `"B2:D4"`). */
  readonly startCell: string;
  /** 2D array of cell values to write starting at `startCell`. */
  readonly rows: ReadonlyArray<readonly CellInput[]>;
  /** When true, string cells starting with `=` are written as formulas. */
  readonly parseFormulas?: boolean;
}

export interface AppendRowsOptions extends SheetSelector {
  /** 2D array of rows to append after the last used row. */
  readonly rows: ReadonlyArray<readonly CellInput[]>;
  /** When true, string cells starting with `=` are written as formulas. */
  readonly parseFormulas?: boolean;
}

export interface SetFormulaOptions extends SheetSelector {
  /** A1 cell address (e.g. `"D5"`). */
  readonly cell: string;
  /** Formula expression (with or without leading `=`). */
  readonly formula: string;
  /** Optional cached result stored alongside the formula in OpenXML. */
  readonly result?: CellScalar;
}

function isFormulaCell(value: unknown): value is FormulaCell {
  return (
    typeof value === "object" &&
    value !== null &&
    "formula" in value &&
    typeof (value as { formula: unknown }).formula === "string"
  );
}

function stripLeadingEquals(formula: string): string {
  const trimmed = formula.trim();
  return trimmed.startsWith("=") ? trimmed.slice(1) : trimmed;
}

function normalizeScalar(value: unknown): CellScalar {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray((value as { richText: unknown }).richText)) {
      return (value as { richText: Array<{ text?: string }> }).richText.map((part) => part.text ?? "").join("");
    }
    if ("text" in value && typeof (value as { text: unknown }).text === "string") {
      return (value as { text: string }).text;
    }
    if ("error" in value && typeof (value as { error: unknown }).error === "string") {
      return (value as { error: string }).error;
    }
    if ("result" in value) {
      return normalizeScalar((value as { result: unknown }).result);
    }
  }
  return String(value);
}

function readCell(cell: ExcelJS.Cell, includeFormulas: boolean): CellOutput {
  const raw = cell.value;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "object" && ("formula" in raw || "sharedFormula" in raw)) {
    const result = normalizeScalar((raw as { result?: unknown }).result);
    if (includeFormulas) {
      return { formula: cell.formula, result };
    }
    return result;
  }
  return normalizeScalar(raw);
}

function toFormulaValue(formula: string, result?: CellScalar | undefined): ExcelJS.CellFormulaValue {
  const clean = stripLeadingEquals(formula);
  if (result === undefined || result === null) {
    return { formula: clean, date1904: false };
  }
  return {
    formula: clean,
    result: typeof result === "boolean" ? (result ? 1 : 0) : result,
    date1904: false,
  };
}

function toExcelValue(input: CellInput, parseFormulas: boolean): ExcelJS.CellValue {
  if (input === null || input === undefined) return null;
  if (isFormulaCell(input)) {
    return toFormulaValue(input.formula, input.result);
  }
  if (parseFormulas && typeof input === "string" && input.trim().startsWith("=")) {
    return toFormulaValue(input);
  }
  return input;
}

function colLettersToNumber(letters: string): number {
  let num = 0;
  for (let i = 0; i < letters.length; i += 1) {
    num = num * 26 + (letters.charCodeAt(i) - 64);
  }
  return num;
}

export interface CellCoord {
  readonly row: number;
  readonly col: number;
}

export function parseCellAddress(address: string): CellCoord {
  const match = /^\$?([A-Za-z]+)\$?([1-9]\d*)$/.exec(address.trim());
  if (!match?.[1] || !match[2]) {
    throw new Error(`invalid A1 cell address: "${address}"`);
  }
  return {
    col: colLettersToNumber(match[1].toUpperCase()),
    row: Number.parseInt(match[2], 10),
  };
}

export function parseRangeAddress(range: string): { readonly start: CellCoord; readonly end: CellCoord } {
  const parts = range.trim().split(":");
  if (parts.length === 1 && parts[0]) {
    const coord = parseCellAddress(parts[0]);
    return { start: coord, end: coord };
  }
  if (parts.length === 2 && parts[0] && parts[1]) {
    const start = parseCellAddress(parts[0]);
    const end = parseCellAddress(parts[1]);
    if (start.row > end.row || start.col > end.col) {
      throw new Error(`invalid A1 range "${range}": start cell must be top-left of end cell`);
    }
    return { start, end };
  }
  throw new Error(`invalid A1 range: "${range}"`);
}

async function loadWorkbook(filePath: string): Promise<ExcelJS.Workbook> {
  if (!existsSync(filePath)) {
    throw new Error(`spreadsheet file not found: "${filePath}"`);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  return wb;
}

async function loadOrCreateWorkbook(filePath: string): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  if (existsSync(filePath)) {
    await wb.xlsx.readFile(filePath);
  }
  return wb;
}

function resolveSheet(wb: ExcelJS.Workbook, sheet?: string | number): ExcelJS.Worksheet {
  if (sheet === undefined) {
    const first = wb.worksheets[0];
    if (!first) throw new Error("workbook contains no worksheets");
    return first;
  }
  if (typeof sheet === "number") {
    const ws = wb.worksheets[sheet];
    if (!ws) throw new Error(`worksheet index ${sheet} out of range (workbook has ${wb.worksheets.length} sheets)`);
    return ws;
  }
  const ws = wb.getWorksheet(sheet);
  if (!ws) {
    throw new Error(`worksheet "${sheet}" not found (available: ${wb.worksheets.map((s) => s.name).join(", ")})`);
  }
  return ws;
}

async function saveWorkbook(wb: ExcelJS.Workbook, filePath: string): Promise<void> {
  mkdirSync(dirname(filePath), { recursive: true });
  await wb.xlsx.writeFile(filePath);
}

/** Lists all worksheet names in an `.xlsx` workbook. */
export async function listSheets(filePath: string): Promise<string[]> {
  const wb = await loadWorkbook(filePath);
  return wb.worksheets.map((ws) => ws.name);
}

/** Reads a worksheet as header-keyed records (`headers: true`, default) or a 2D cell array (`headers: false`). */
export async function readSheet(
  filePath: string,
  options: ReadSheetOptions & { readonly headers: false },
): Promise<CellOutput[][]>;
export async function readSheet(
  filePath: string,
  options?: ReadSheetOptions & { readonly headers?: true },
): Promise<Array<Record<string, CellOutput>>>;
export async function readSheet(
  filePath: string,
  options: ReadSheetOptions = {},
): Promise<Array<Record<string, CellOutput>> | CellOutput[][]> {
  const wb = await loadWorkbook(filePath);
  const ws = resolveSheet(wb, options.sheet);
  const includeFormulas = options.includeFormulas ?? false;
  const useHeaders = options.headers ?? true;

  const colCount = ws.columnCount;
  const rowCount = ws.rowCount;
  if (colCount === 0 || rowCount === 0) return [];

  const matrix: CellOutput[][] = [];
  for (let r = 1; r <= rowCount; r += 1) {
    const row = ws.getRow(r);
    const cells: CellOutput[] = [];
    let hasValue = false;
    for (let c = 1; c <= colCount; c += 1) {
      const val = readCell(row.getCell(c), includeFormulas);
      if (val !== null) hasValue = true;
      cells.push(val);
    }
    if (hasValue) matrix.push(cells);
  }

  if (!useHeaders) return matrix;
  const headerRow = matrix[0];
  if (!headerRow) return [];
  const headerNames = headerRow.map((h, i) => (h === null || h === "" ? `col_${i + 1}` : String(h)));

  return matrix.slice(1).map((row) => {
    const record: Record<string, CellOutput> = {};
    for (let i = 0; i < headerNames.length; i += 1) {
      const key = headerNames[i];
      if (key !== undefined) {
        record[key] = row[i] ?? null;
      }
    }
    return record;
  });
}

/** Reads an A1-notation range (e.g. `"A1:D5"` or `"C2"`) into a 2D array. */
export async function readRange(filePath: string, options: ReadRangeOptions): Promise<CellOutput[][]> {
  const wb = await loadWorkbook(filePath);
  const ws = resolveSheet(wb, options.sheet);
  const { start, end } = parseRangeAddress(options.range);
  const includeFormulas = options.includeFormulas ?? false;

  const result: CellOutput[][] = [];
  for (let r = start.row; r <= end.row; r += 1) {
    const rowValues: CellOutput[] = [];
    for (let c = start.col; c <= end.col; c += 1) {
      rowValues.push(readCell(ws.getCell(r, c), includeFormulas));
    }
    result.push(rowValues);
  }
  return result;
}

/** Creates or replaces a worksheet in an `.xlsx` workbook (preserving any other sheets). */
export async function writeSheet(
  filePath: string,
  options: WriteSheetOptions,
): Promise<{ readonly sheet: string; readonly rowCount: number }> {
  if (options.rows && options.records) {
    throw new Error('writeSheet accepts either "rows" or "records", not both');
  }
  const sheetName = options.sheet ?? "Sheet1";
  const parseFormulas = options.parseFormulas ?? false;
  const wb = await loadOrCreateWorkbook(filePath);
  const existing = wb.getWorksheet(sheetName);
  if (existing) {
    wb.removeWorksheet(existing.id);
  }
  const ws = wb.addWorksheet(sheetName);

  let rowCount = 0;
  if (options.records) {
    const headers = options.headers ?? Array.from(new Set(options.records.flatMap((record) => Object.keys(record))));
    if (headers.length > 0) {
      ws.addRow([...headers]);
      rowCount += 1;
    }
    for (const record of options.records) {
      ws.addRow(headers.map((h) => toExcelValue(record[h] ?? null, parseFormulas)));
      rowCount += 1;
    }
  } else {
    if (options.headers && options.headers.length > 0) {
      ws.addRow([...options.headers]);
      rowCount += 1;
    }
    for (const row of options.rows ?? []) {
      ws.addRow(row.map((cell) => toExcelValue(cell, parseFormulas)));
      rowCount += 1;
    }
  }

  await saveWorkbook(wb, filePath);
  return { sheet: sheetName, rowCount };
}

/** Writes a 2D array starting at `startCell` (e.g. `"B2"`), preserving the rest of the workbook. */
export async function writeRange(
  filePath: string,
  options: WriteRangeOptions,
): Promise<{ readonly sheet: string; readonly cellsWritten: number }> {
  const { start } = parseRangeAddress(options.startCell);
  const parseFormulas = options.parseFormulas ?? false;
  const wb = await loadOrCreateWorkbook(filePath);
  let ws: ExcelJS.Worksheet;
  if (typeof options.sheet === "string" && !wb.getWorksheet(options.sheet)) {
    ws = wb.addWorksheet(options.sheet);
  } else if (wb.worksheets.length === 0) {
    ws = wb.addWorksheet(typeof options.sheet === "string" ? options.sheet : "Sheet1");
  } else {
    ws = resolveSheet(wb, options.sheet);
  }

  let cellsWritten = 0;
  for (let r = 0; r < options.rows.length; r += 1) {
    const row = options.rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c += 1) {
      ws.getCell(start.row + r, start.col + c).value = toExcelValue(row[c] ?? null, parseFormulas);
      cellsWritten += 1;
    }
  }

  await saveWorkbook(wb, filePath);
  return { sheet: ws.name, cellsWritten };
}

/** Appends rows after the last used row in an existing worksheet. */
export async function appendRows(
  filePath: string,
  options: AppendRowsOptions,
): Promise<{ readonly sheet: string; readonly appended: number; readonly rowCount: number }> {
  const parseFormulas = options.parseFormulas ?? false;
  const wb = await loadWorkbook(filePath);
  const ws = resolveSheet(wb, options.sheet);

  for (const row of options.rows) {
    ws.addRow(row.map((cell) => toExcelValue(cell, parseFormulas)));
  }

  await saveWorkbook(wb, filePath);
  return { sheet: ws.name, appended: options.rows.length, rowCount: ws.rowCount };
}

/** Lists all formula cells (address, formula expression, and cached result) in a worksheet. */
export async function readFormulas(filePath: string, options: SheetSelector = {}): Promise<FormulaEntry[]> {
  const wb = await loadWorkbook(filePath);
  const ws = resolveSheet(wb, options.sheet);
  const entries: FormulaEntry[] = [];

  ws.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      const raw = cell.value;
      if (raw !== null && typeof raw === "object" && ("formula" in raw || "sharedFormula" in raw)) {
        entries.push({
          address: cell.address,
          formula: cell.formula,
          result: normalizeScalar((raw as { result?: unknown }).result),
        });
      }
    });
  });

  return entries;
}

/** Sets a formula (and optional cached result) on a single cell in an `.xlsx` workbook. */
export async function setFormula(
  filePath: string,
  options: SetFormulaOptions,
): Promise<{ readonly sheet: string; readonly address: string; readonly formula: string }> {
  const { row, col } = parseCellAddress(options.cell);
  const wb = await loadWorkbook(filePath);
  const ws = resolveSheet(wb, options.sheet);
  const formula = stripLeadingEquals(options.formula);
  const cell = ws.getCell(row, col);
  cell.value = toFormulaValue(formula, options.result);

  await saveWorkbook(wb, filePath);
  return { sheet: ws.name, address: cell.address, formula };
}
