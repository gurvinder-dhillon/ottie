import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { Journal, journalExecutorPlugin } from "@ottie-ai/journal";
import { NotInWorkflowError, createRuntime, workflow, z } from "@ottie-ai/sdk";
import { createPlugin, excelReadSheet } from "./index.js";
import { activityStep, excel, excelSteps } from "./steps.js";

// #233 (ADR-009 §7): the pack's activities as function-style steps journal exactly as `ctx.step` wrapping
// `kernel.activities.run` does: the same step names, statuses, attempts and results, and the same retry policy
// when a run is interrupted.

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures", "invoices.xlsx");
const FLOW_ID = "finance.reconcile-invoices";
const Input = z.object({ source: z.string(), destination: z.string() });
type Formulas = { formulas: Array<{ address: string; formula: string; result: string | number | boolean | null }> };

const dirs: string[] = [];
const kernels: OttieKernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ottie-excel-steps-"));
  dirs.push(dir);
  const db = join(dir, "journal.db");
  const kernel = new OttieKernel();
  kernels.push(kernel);
  await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
  await kernel.registerPlugin(createPlugin());
  const runtime = createRuntime({ kernel, project: "finance", environment: "test" });

  // Today's style: ctx.step around the kernel's activity registry.
  const ctxFlow = workflow({
    id: FLOW_ID,
    input: Input,
    async run(ctx, input) {
      const { sheets } = await ctx.step(
        "excel.list-sheets",
        () => kernel.activities.run<{ sheets: string[] }>("excel.list-sheets", { filePath: input.source }),
        { readOnly: true },
      );
      const { formulas } = await ctx.step(
        "excel.read-formulas",
        () => kernel.activities.run<Formulas>("excel.read-formulas", { filePath: input.source, sheet: "Invoices" }),
        { readOnly: true },
      );
      const total = formulas.find((f) => f.address === "D5")?.result ?? null;
      const written = await ctx.step("excel.write-sheet", () =>
        kernel.activities.run<{ sheet: string; rowCount: number }>("excel.write-sheet", {
          filePath: input.destination,
          sheet: "Report",
          headers: ["Metric", "Value"],
          rows: [
            ["SheetCount", sheets.length],
            ["InvoiceTotal", total],
          ],
        }),
      );
      return { sheets, total, rowCount: written.rowCount };
    },
  });

  // The function style: the pack's activities are the steps.
  const fnFlow = workflow(
    FLOW_ID,
    async (input) => {
      const { sheets } = await excel.listSheets({ filePath: input.source });
      const { formulas } = await excel.readFormulas({ filePath: input.source, sheet: "Invoices" });
      const total = formulas.find((f) => f.address === "D5")?.result ?? null;
      const written = await excel.writeSheet({
        filePath: input.destination,
        sheet: "Report",
        headers: ["Metric", "Value"],
        rows: [
          ["SheetCount", sheets.length],
          ["InvoiceTotal", total],
        ],
      });
      return { sheets, total, rowCount: written.rowCount };
    },
    { input: Input },
  );

  const input = (runId: string) => ({ source: FIXTURE, destination: join(dir, `${runId}.xlsx`) });
  return { db, dir, runtime, ctxFlow, fnFlow, input };
}

/** What the journal holds for a run's steps, without timestamps. */
function journalOf(db: string, runId: string) {
  const journal = new Journal(db);
  try {
    return journal.steps(runId).map((s) => ({
      name: s.name,
      status: s.status,
      attempts: s.attempts,
      lastError: s.lastError,
      result: s.name === "$input" ? "(input)" : journal.stepResult(runId, s.name),
    }));
  } finally {
    journal.close();
  }
}

/** Leaves the journal as a crash inside step `name` would: that step started, later steps gone, the owner dead. */
function interruptAt(db: string, runId: string, name: string) {
  const sqlite = new DatabaseSync(db);
  try {
    const row = sqlite.prepare("SELECT seq FROM steps WHERE run_id = ? AND name = ?").get(runId, name) as
      { seq: number } | undefined;
    if (!row) throw new Error(`no step "${name}" in run "${runId}"`);
    sqlite.prepare("DELETE FROM steps WHERE run_id = ? AND seq > ?").run(runId, row.seq);
    sqlite
      .prepare("UPDATE steps SET status = 'started', result = NULL, finished_at = NULL WHERE run_id = ? AND seq = ?")
      .run(runId, row.seq);
    sqlite
      .prepare("UPDATE runs SET status = 'running', result = NULL, owner_id = NULL, lease_until = NULL WHERE id = ?")
      .run(runId);
  } finally {
    sqlite.close();
  }
}

describe("excel steps (function style)", () => {
  it("journal exactly as ctx.step around kernel.activities.run", async () => {
    const { db, runtime, ctxFlow, fnFlow, input } = await setup();
    const viaCtx = await runtime.run(ctxFlow, input("ctx"), { runId: "ctx" });
    const viaFn = await runtime.run(fnFlow, input("fn"), { runId: "fn" });

    expect(viaCtx).toMatchObject({ status: "completed", result: { sheets: ["Invoices", "Metadata"], total: 177.5 } });
    expect({ ...viaFn, runId: "ctx" }).toEqual(viaCtx);
    expect(journalOf(db, "fn").map((s) => s.name)).toEqual([
      "$input",
      "excel.list-sheets",
      "excel.read-formulas",
      "excel.write-sheet",
    ]);
    expect(journalOf(db, "fn")).toEqual(journalOf(db, "ctx"));
  });

  it("an interrupted read runs again and an interrupted write pauses, as in the ctx style", async () => {
    const { db, runtime, ctxFlow, fnFlow, input } = await setup();
    for (const [runId, flow] of [
      ["ctx", ctxFlow],
      ["fn", fnFlow],
    ] as const) {
      await runtime.run(flow, input(runId), { runId });
      interruptAt(db, runId, "excel.read-formulas");
      expect(await runtime.run(flow, input(runId), { runId })).toMatchObject({ status: "completed" });
      interruptAt(db, runId, "excel.write-sheet");
      expect(await runtime.run(flow, input(runId), { runId })).toMatchObject({
        status: "paused",
        step: "excel.write-sheet",
      });
    }
    expect(journalOf(db, "fn")).toEqual(journalOf(db, "ctx"));
    expect(journalOf(db, "fn").find((s) => s.name === "excel.read-formulas")?.attempts).toBe(2);
  });

  it("excelSteps renames and keys steps; activityStep makes any activity a step; outside a run they throw", async () => {
    const { db, runtime } = await setup();
    const named = excelSteps({ readSheet: { name: "read-invoices" } });
    const readEach = activityStep(excelReadSheet, { name: "read", key: (input) => String(input.sheet) });
    const flow = workflow("t.excel-names", async () => {
      const invoices = await named.readSheet({ filePath: FIXTURE, sheet: "Invoices" });
      for (const sheet of ["Invoices", "Metadata"]) await readEach({ filePath: FIXTURE, sheet });
      return invoices.rows.length;
    });
    expect(await runtime.run(flow, null, { runId: "names" })).toMatchObject({ status: "completed", result: 4 });
    expect(journalOf(db, "names").map((s) => s.name)).toEqual([
      "$input",
      "read-invoices",
      "read:Invoices",
      "read:Metadata",
    ]);

    await expect(excel.listSheets({ filePath: FIXTURE })).rejects.toThrow(NotInWorkflowError);
    await expect(excel.listSheets({ filePath: FIXTURE })).rejects.toThrow(/excel\.list-sheets/);
  });

  it("validates input as the kernel's activity registry does", async () => {
    const { runtime } = await setup();
    const flow = workflow("t.excel-invalid", async () => {
      // @ts-expect-error filePath is required
      await excel.listSheets({});
      return null;
    });
    const outcome = await runtime.run(flow, null, { runId: "invalid" });
    expect(outcome).toMatchObject({ status: "failed" });
    expect(JSON.stringify(outcome)).toMatch(/Activity \\"excel\.list-sheets\\" input is invalid/);
  });
});
