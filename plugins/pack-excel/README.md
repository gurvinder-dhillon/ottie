# @taskwright/pack-excel

Read and write Excel (`.xlsx`) spreadsheets — sheets, A1 ranges, rows, and formulas — inside Taskwright flows (PH1-T13). It is a thin wrapper (ADR-006 §11) around [`exceljs`](https://www.npmjs.com/package/exceljs) (MIT) and ships both direct TypeScript helpers and a typed Taskwright activity pack (ADR-006 §4).

## Direct helpers in flows

```ts
import { appendRows, readFormulas, readRange, readSheet, setFormula, writeSheet } from "@taskwright/pack-excel";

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

Register the plugin in a `TaskwrightKernel` (or add `"@taskwright/pack-excel"` to `taskwright.config.json`):

```ts
import { createPlugin } from "@taskwright/pack-excel";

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
