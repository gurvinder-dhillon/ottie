// SPDX-License-Identifier: Apache-2.0
// Shared rules of the Phase 1 exit suite (PH1-T22). Every check ends in one of three states:
//   pass     the criterion is met and was observed in this run;
//   fail     it was tried and is not met (always fails the suite);
//   pending  what it needs does not exist yet (the SDK, the release, an OS run). Normal runs report it and stay
//            green, so the suite can live in CI while Phase 1 is built; TASKWRIGHT_EXIT_STRICT=1 turns every pending
//            check into a failure. The strict run is the one that proves Phase 1 done.
// Each check prints one scoreboard line and, with TASKWRIGHT_EXIT_EVIDENCE_DIR, appends it to scoreboard.jsonl.

import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STRICT = process.env["TASKWRIGHT_EXIT_STRICT"] === "1";
export const EVIDENCE_DIR = process.env["TASKWRIGHT_EXIT_EVIDENCE_DIR"];

/** The repository root (this file is examples/phase1-exit/src/exit.ts, or its dist/ copy). */
export const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");

export type ExitStatus = "pass" | "fail" | "pending";

export interface ExitResult {
  /** Exit criterion: E1 reference automations, E2 healing, E3 clean installs. */
  readonly criterion: "E1" | "E2" | "E3";
  readonly check: string;
  readonly status: ExitStatus;
  readonly detail: string;
}

/** Prints a scoreboard line and saves it as evidence. */
export function report(result: ExitResult): void {
  console.log(`[PH1 exit] ${result.criterion} ${result.status.toUpperCase().padEnd(7)} ${result.check}: ${result.detail}`);
  if (EVIDENCE_DIR) {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    appendFileSync(join(EVIDENCE_DIR, "scoreboard.jsonl"), JSON.stringify({ ...result, strict: STRICT }) + "\n");
  }
}

/** The test context's `skip`, as vitest passes it. */
export interface SkipContext {
  skip(note?: string): void;
}

/**
 * Reports a check as pending: in a strict run it fails, otherwise the test is skipped with the reason, so it shows
 * up as skipped (not passed) in every report.
 */
export function pending(ctx: SkipContext, criterion: ExitResult["criterion"], check: string, why: string): void {
  report({ criterion, check, status: "pending", detail: why });
  if (STRICT) throw new Error(`Phase 1 exit check "${check}" is pending: ${why}`);
  ctx.skip(why);
}
