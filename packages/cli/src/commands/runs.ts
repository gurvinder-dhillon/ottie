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
