# @ottie-ai/pack-excel

Read and write Excel (`.xlsx`) spreadsheets — sheets, A1 ranges, rows, and formulas — inside Ottie flows (PH1-T13). It is a thin wrapper (ADR-006 §11) around [`exceljs`](https://www.npmjs.com/package/exceljs) (MIT) and ships both direct TypeScript helpers and a typed Ottie activity pack (ADR-006 §4).

## Steps in flows

Every activity of the pack is also a step (ADR-009): `excel.readSheet(input)` runs the `excel.read-sheet` activity as one journaled step of the running workflow. Reads are read-only, so they run again after an interruption; an interrupted write pauses the run, so nothing is written twice.

```ts
import { excel, excelSteps } from "@ottie-ai/pack-excel/steps";
import { workflow, z } from "@ottie-ai/sdk";

// A step that runs more than once in a run needs a key; the journal names the calls excel.append-rows:<key>.
const { appendRows } = excelSteps({ appendRows: { key: (input) => String(input.rows[0]?.[0]) } });

export default workflow(
  "finance.reconcile-invoices",
  async (input) => {
    const { sheets } = await excel.listSheets({ filePath: input.source });
    const { rows } = await excel.readRange({ filePath: input.source, sheet: "Invoices", range: "A2:D4" });
    for (const row of rows) await appendRows({ filePath: input.report, sheet: "Summary", rows: [row] });
    return sheets.length;
  },
  { input: z.object({ source: z.string(), report: z.string() }) },
);
```

| Step                                     | Activity               | Default              |
| ---------------------------------------- | ---------------------- | -------------------- |
| `listSheets`, `readSheet`, `readRange`   | `excel.list-sheets`, … | `readOnly`           |
| `readFormulas`                           | `excel.read-formulas`  | `readOnly`           |
| `writeSheet`, `writeRange`, `appendRows` | `excel.write-sheet`, … | pause if interrupted |
| `setFormula`                             | `excel.set-formula`    | pause if interrupted |

`excelSteps(options)` sets any step's journal `name`, `key`, `check`, `idempotencyKey`, `retry` or `postCondition` over these defaults, and `activityStep(activity, options)` makes a single activity a step. A step journals the activity's whole result; to keep only part of it, call a direct helper inside your own `step()`.

The steps need `@ottie-ai/sdk` (an optional peer dependency). They call the activity directly, with the same input and output validation as the kernel, so no plugin has to be registered. `ctx.step` with the direct helpers or `kernel.activities.run` keeps working, and the two styles mix in one flow.

## Direct helpers in flows

```ts
import { appendRows, readFormulas, readRange, readSheet, setFormula, writeSheet } from "@ottie-ai/pack-excel";

const rows = await readSheet("invoices.xlsx", { sheet: "Invoices" });
const totals = await readRange("invoices.xlsx", { sheet: "Invoices", range: "A1:D5" });
const formulas = await readFormulas("invoices.xlsx", { sheet: "Invoices" });

await writeSheet("report.xlsx", {
  sheet: "Summary",
  headers: ["Item", "Qty", "UnitPrice", "Total"],
  rows: [
    ["Widget", 3, 12.5, { formula: "B2*C2", result: 37.5 }],
    ["Gadget", 2, 20, { formula: "B3*C3", result: 40 }],
    ["Grand Total", null, null, { formula: "SUM(D2:D3)", result: 77.5 }],
  ],
});

await appendRows("report.xlsx", { sheet: "Summary", rows: [["Note", "Approved"]] });
await setFormula("report.xlsx", { sheet: "Summary", cell: "D4", formula: "SUM(D2:D3)", result: 77.5 });
```

## Activity pack plugin

Register the plugin in a `OttieKernel` (or add `"@ottie-ai/pack-excel"` to `ottie.config.json`):

```ts
import { createPlugin } from "@ottie-ai/pack-excel";

await kernel.registerPlugin(createPlugin());
const sheets = await kernel.activities.run("excel.list-sheets", { filePath: "invoices.xlsx" });
```

Provided activities:

- `excel.list-sheets` — list worksheet names in a workbook
- `excel.read-sheet` — read a worksheet as header-keyed records or 2D arrays
- `excel.read-range` — read an A1 range (e.g. `A1:D5` or `C2`)
- `excel.write-sheet` — create or replace a worksheet from rows/records (supports `{ formula, result }` cells)
- `excel.write-range` — write a 2D array starting at an A1 cell while preserving the rest of the workbook
- `excel.append-rows` — append rows to an existing worksheet
- `excel.read-formulas` — list all formula cells (`address`, `formula`, `result`) in a worksheet
- `excel.set-formula` — write a formula (and optional cached result) into a single cell

Licence: Apache-2.0.
