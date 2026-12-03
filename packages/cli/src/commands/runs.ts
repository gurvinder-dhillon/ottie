import { existsSync } from "node:fs";
import { Journal } from "@taskwright/journal";
import type { RunFilter, RunInfo, StepInfo } from "@taskwright/journal";
import type { RunEvent, RunEventSummary } from "@taskwright/protocol";
import { resolveJournalPath } from "../config.js";

export interface RunListEntry {
  readonly run: RunInfo;
  readonly summary: RunEventSummary;
}

export interface RunDetail {
  readonly run: RunInfo;
  readonly steps: StepInfo[];
  readonly summary: RunEventSummary;
  readonly events: RunEvent[];
}

export function listRuns(cwd: string, dbPath?: string, filter: RunFilter = {}): RunListEntry[] {
  const full = resolveJournalPath(cwd, dbPath);
  if (!existsSync(full)) {
    return [];
  }
  const journal = new Journal(full);
  try {
    return journal.listRuns(filter).map((run) => ({
      run,
      summary: journal.eventSummary(run.runId),
    }));
  } finally {
    journal.close();
  }
}

export function listRunDetails(cwd: string, dbPath?: string, filter: RunFilter = {}): RunDetail[] {
  const full = resolveJournalPath(cwd, dbPath);
  if (!existsSync(full)) {
    return [];
  }
  const journal = new Journal(full);
  try {
    return journal.listRuns(filter).map((run) => ({
      run,
      steps: journal.steps(run.runId),
      summary: journal.eventSummary(run.runId),
      events: journal.events(run.runId),
    }));
  } finally {
    journal.close();
  }
}

export function inspectRun(cwd: string, runId: string, dbPath?: string): RunDetail | undefined {
  const full = resolveJournalPath(cwd, dbPath);
  if (!existsSync(full)) {
    return undefined;
  }
  const journal = new Journal(full);
  try {
    const run = journal.getRun(runId);
    if (!run) {
      return undefined;
    }
    return {
      run,
      steps: journal.steps(runId),
      summary: journal.eventSummary(runId),
      events: journal.events(runId),
    };
  } finally {
    journal.close();
  }
}

/** Formats a single cell according to RFC 4180 (quotes cells containing commas, quotes, CR, or LF). */
function csvCell(value: string | number | boolean | undefined): string {
  if (value === undefined) return "";
  const text = String(value);
  if (text.includes(",") || text.includes('"') || text.includes("\n") || text.includes("\r")) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function csvRow(cells: ReadonlyArray<string | number | boolean | undefined>): string {
  return cells.map(csvCell).join(",");
}

/** Exports matched runs as RFC-4180 CSV (one row per run, with identity and summary metrics). */
export function formatRunsCsv(entries: readonly RunListEntry[]): string {
  const header = csvRow([
    "run_id",
    "status",
    "project",
    "environment",
    "flow_id",
    "flow_version",
    "trigger_kind",
    "trigger_id",
    "model_calls",
    "cost_usd",
    "duration_ms",
    "created_at",
    "updated_at",
    "reason",
    "paused_step",
  ]);
  const rows = entries.map(({ run, summary }) =>
    csvRow([
      run.runId,
      run.status,
      run.identity?.project,
      run.identity?.environment,
      run.identity?.flow.id,
      run.identity?.flow.version,
      run.identity?.trigger.kind,
      run.identity?.trigger.id,
      summary.model_calls,
      summary.cost_usd,
      summary.duration_ms,
      run.createdAt,
      run.updatedAt,
      run.reason,
      run.pausedStep,
    ]),
  );
  return [header, ...rows].join("\n");
}

/** Exports journaled steps across one or more runs as RFC-4180 CSV. */
export function formatStepsCsv(details: readonly RunDetail[]): string {
  const header = csvRow([
    "run_id",
    "project",
    "environment",
    "flow_id",
    "seq",
    "name",
    "status",
    "attempts",
    "started_at",
    "finished_at",
    "last_error",
  ]);
  const rows: string[] = [];
  for (const { run, steps } of details) {
    for (const step of steps) {
      rows.push(
        csvRow([
          run.runId,
          run.identity?.project,
          run.identity?.environment,
          run.identity?.flow.id,
          step.seq,
          step.name,
          step.status,
          step.attempts,
          step.startedAt,
          step.finishedAt,
          step.lastError,
        ]),
      );
    }
  }
  return [header, ...rows].join("\n");
}

/** Exports structured run events across one or more runs as RFC-4180 CSV. */
export function formatEventsCsv(details: readonly RunDetail[]): string {
  const header = csvRow([
    "run_id",
    "seq",
    "ts",
    "type",
    "project",
    "environment",
    "flow_id",
    "step",
    "attempt",
    "duration_ms",
    "action",
    "selector",
    "model",
    "model_calls",
    "input_tokens",
    "output_tokens",
    "cost_usd",
    "error_code",
    "error",
  ]);
  const rows: string[] = [];
  for (const { run, events } of details) {
    for (const ev of events) {
      rows.push(
        csvRow([
          ev.run_id,
          ev.seq,
          ev.ts,
          ev.type,
          ev.project ?? run.identity?.project,
          ev.environment ?? run.identity?.environment,
          ev.flow_id ?? run.identity?.flow.id,
          ev.step,
          ev.attempt,
          ev.duration_ms,
          ev.action,
          ev.selector,
          ev.model,
          ev.model_calls,
          ev.input_tokens,
          ev.output_tokens,
          ev.cost_usd,
          ev.error_code,
          ev.error,
        ]),
      );
    }
  }
  return [header, ...rows].join("\n");
}
