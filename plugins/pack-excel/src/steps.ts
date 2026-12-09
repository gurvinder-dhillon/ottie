// SPDX-License-Identifier: Apache-2.0
// The Excel pack's activities as function-style steps (ADR-009 §7): `import { excel } from "@ottie-ai/pack-excel/steps"`.

import { packSteps } from "./activity-step.js";
import type { PackStepOptions, PackSteps } from "./activity-step.js";
import {
  excelAppendRows,
  excelListSheets,
  excelReadFormulas,
  excelReadRange,
  excelReadSheet,
  excelSetFormula,
  excelWriteRange,
  excelWriteSheet,
} from "./index.js";

export { activityStep } from "./activity-step.js";
export type { ActivityInput, ActivityOutput, ActivityStep, ActivityStepOptions } from "./activity-step.js";

const activities = {
  listSheets: excelListSheets,
  readSheet: excelReadSheet,
  readRange: excelReadRange,
  readFormulas: excelReadFormulas,
  writeSheet: excelWriteSheet,
  writeRange: excelWriteRange,
  appendRows: excelAppendRows,
  setFormula: excelSetFormula,
};

/** The Excel steps, keyed by name: `excel.readSheet(input)` runs the `excel.read-sheet` activity as one step. */
export type ExcelSteps = PackSteps<typeof activities>;
/** Options for each Excel step: its journal `name`, `key`, `check`, `idempotencyKey`, `retry` or `postCondition`. */
export type ExcelStepOptions = PackStepOptions<typeof activities>;

// Reads may run again after an interruption. Writes keep the default: an interrupted write pauses the run.
const defaults: ExcelStepOptions = {
  listSheets: { readOnly: true },
  readSheet: { readOnly: true },
  readRange: { readOnly: true },
  readFormulas: { readOnly: true },
};

/**
 * The Excel activities as steps, with `options` merged over the defaults. Use it to rename a step or to give one
 * that runs more than once in a run a `key`.
 *
 * @example
 * const excel = excelSteps({ appendRows: { key: (input) => String(input.rows[0]?.[0]) } });
 */
export function excelSteps(options: ExcelStepOptions = {}): ExcelSteps {
  return packSteps(activities, defaults, options);
}

/**
 * The Excel activities as steps, each journaled under its activity id (`excel.read-sheet`, …). Call them from
 * inside a running workflow.
 *
 * @example
 * const rows = await excel.readSheet({ filePath: "invoices.xlsx", sheet: "Invoices" });
 */
export const excel: ExcelSteps = excelSteps();
