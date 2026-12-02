// SPDX-License-Identifier: Apache-2.0
// The in-house step journal: the Phase 0 subset of ADR-004 on Node's built-in SQLite (`node:sqlite`).
// Adapted from the G-S02 spike (spikes/journal/inhouse/journal.mjs, this repository, removed in PH0-T05).
//
// Semantics (ADR-004 §2):
//   - A step's "started" marker is committed before its body runs; its result is committed before the next
//     step starts. On resume, a completed step returns its journaled result without running.
//   - Execution is at-least-once. A step that started but never finished ("interrupted") is handled by its
//     policy: readOnly runs again; idempotencyKey runs again with the same key; check is probed first and a
//     value it returns marks the step done; otherwise (state-changing, unprotected) the run PAUSES.
//     retry: "never" always pauses on interruption.
//   - Workflow code between steps must be deterministic: on resume, the nth step must have the same name as
//     the journaled nth step, or the run fails with NonDeterminismError instead of guessing.

import { DatabaseSync } from "node:sqlite";
import { RunEventInputSchema, summarizeRunEvents } from "@taskwright/protocol";
import type { RunEvent, RunEventInput, RunEventSummary } from "@taskwright/protocol";

/** A value that can be journaled: what JSON can represent exactly. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type RunStatus = "running" | "completed" | "paused" | "failed";

/** How a step stays safe when it is interrupted (ADR-004 §2.4). Serializable, so it can cross RPC. */
export interface StepPolicy {
  /** The step only reads: it may run again after an interruption. */
  readonly readOnly?: boolean;
  /** Passed to the step body; the target deduplicates, so the step may run again with the same key. */
  readonly idempotencyKey?: string;
  /** Pause for a person on interruption, even if a check or key exists. */
  readonly retry?: "never";
  /** The caller has a read-only probe to run before a retry (see StepOptions.check). */
  readonly check?: boolean;
}

export interface StepOptions<T extends Json> extends Omit<StepPolicy, "check"> {
  /** Read-only probe run before a retry: a value means "already done, with this result"; undefined means "run it". */
  readonly check?: () => T | undefined | Promise<T | undefined>;
}

export interface StepContext {
  readonly idempotencyKey?: string;
  /** 1 on the first attempt, higher when an interrupted step runs again. */
  readonly attempt: number;
}

export interface WorkflowContext {
  step<T extends Json>(name: string, body: (ctx: StepContext) => T | Promise<T>, options?: StepOptions<T>): Promise<T>;
}

export type Workflow<T extends Json> = (ctx: WorkflowContext) => Promise<T>;

export type RunOutcome<T extends Json = Json> =
  | { readonly status: "completed"; readonly runId: string; readonly result: T; readonly resumed: boolean }
  | {
      readonly status: "paused";
      readonly runId: string;
      readonly step: string;
      readonly reason: string;
      readonly resumed: boolean;
    }
  | { readonly status: "failed"; readonly runId: string; readonly step?: string; readonly error: string };

/** What the journal decides when a step is reached (also the result of the `journal/stepBegin` RPC). */
export type StepDecision =
  | { readonly decision: "replay"; readonly result: Json }
  | { readonly decision: "run"; readonly attempt: number }
  | { readonly decision: "probe" }
  | { readonly decision: "pause"; readonly reason: string };

/** How a person resolves a paused run: confirm the step happened (with its result), or allow it to run again. */
export type PauseResolution =
  { readonly step: string; readonly result: Json } | { readonly step: string; readonly rerun: true };

export interface RunInfo {
  readonly runId: string;
  readonly status: RunStatus;
  readonly reason?: string;
  readonly pausedStep?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StepInfo {
  readonly runId: string;
  readonly seq: number;
  readonly name: string;
  readonly status: "started" | "done";
  readonly attempts: number;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly lastError?: string;
}

/** Points where a test can kill the process (the ADR-004 contract suite). Never set in production. */
export type FaultPoint = "before-start" | "after-start" | "after-body" | "after-done";

export interface JournalOptions {
  /** Test-only seam: called at each fault point of each step. */
  readonly faultInjection?: (step: string, point: FaultPoint) => void;
  /** Clock, for tests. */
  readonly now?: () => Date;
}

export class PausedError extends Error {
  constructor(
    readonly step: string,
    readonly reason: string,
  ) {
    super(`run paused at step "${step}": ${reason}`);
    this.name = "PausedError";
  }
}

export class NonDeterminismError extends Error {
  constructor(runId: string, seq: number, expected: string, got: string) {
    super(
      `run "${runId}" is not deterministic: step ${seq + 1} was "${expected}" when journaled but is "${got}" now. ` +
        "Workflow code between steps must not depend on the clock, randomness or I/O (ADR-004 §2.1).",
    );
    this.name = "NonDeterminismError";
  }
}

export class JournalValueError extends Error {
  constructor(what: string, path: string, detail: string) {
    super(`${what} is not journalable at ${path}: ${detail}. Return plain JSON (objects, arrays, strings, numbers).`);
    this.name = "JournalValueError";
  }
}

const SCHEMA_VERSION = 2;

/** Throws unless `value` survives JSON exactly (no undefined, functions, Dates, Maps, NaN, cycles…). */
export function assertJson(
  value: unknown,
  what = "value",
  path = "$",
  seen = new Set<object>(),
): asserts value is Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new JournalValueError(what, path, `${value} is not a finite number`);
    return;
  }
  if (typeof value !== "object") throw new JournalValueError(what, path, `a ${typeof value}`);
  if (seen.has(value)) throw new JournalValueError(what, path, "a circular reference");
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertJson(item, what, `${path}[${i}]`, seen));
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new JournalValueError(what, path, `an instance of ${value.constructor?.name ?? "a class"}`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new JournalValueError(what, `${path}.${key}`, "undefined");
      assertJson(item, what, `${path}.${key}`, seen);
    }
  }
  seen.delete(value);
}

interface RunRow {
  status: RunStatus;
  reason: string | null;
  paused_step: string | null;
  result: string | null;
  created_at: string;
  updated_at: string;
}

interface StepRow {
  seq: number;
  name: string;
  status: "started" | "done";
  result: string | null;
  attempts: number;
  started_at: string;
  finished_at: string | null;
  last_error: string | null;
}

export class Journal implements Disposable {
  private readonly db: DatabaseSync;
  private readonly fault: (step: string, point: FaultPoint) => void;
  private readonly now: () => Date;
  private closed = false;

  constructor(path: string, options: JournalOptions = {}) {
    this.db = new DatabaseSync(path);
    this.fault = options.faultInjection ?? (() => {});
    this.now = options.now ?? (() => new Date());
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > SCHEMA_VERSION) {
      this.db.close();
      throw new Error(
        `journal ${path} has schema version ${version}; this version of Taskwright reads ${SCHEMA_VERSION}`,
      );
    }
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'paused', 'failed')),
        reason TEXT,
        paused_step TEXT,
        result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS steps (
        run_id TEXT NOT NULL REFERENCES runs (id),
        seq INTEGER NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('started', 'done')),
        result TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        last_error TEXT,
        PRIMARY KEY (run_id, name),
        UNIQUE (run_id, seq)
      );
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL REFERENCES runs (id),
        seq INTEGER NOT NULL,
        ts TEXT NOT NULL,
        type TEXT NOT NULL,
        model_calls INTEGER NOT NULL DEFAULT 0,
        payload TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  // ---------------------------------------------------------------- high-level API

  /**
   * Runs (or resumes) a workflow. Completed steps replay their journaled results; the run ends completed,
   * paused (an unprotected state-changing step was interrupted) or failed (a step or the workflow threw).
   */
  async run<T extends Json>(runId: string, workflow: Workflow<T>): Promise<RunOutcome<T>> {
    const begun = this.beginRun(runId);
    if (begun.status === "completed") {
      return { status: "completed", runId, result: begun.result as T, resumed: true };
    }
    if (begun.status === "paused") {
      return { status: "paused", runId, step: begun.pausedStep ?? "", reason: begun.reason ?? "", resumed: true };
    }
    const resumed = begun.resumed;
    let seq = 0;
    const seen = new Set<string>();
    let current: string | undefined;
    const ctx: WorkflowContext = {
      step: async <S extends Json>(
        name: string,
        body: (c: StepContext) => S | Promise<S>,
        options: StepOptions<S> = {},
      ): Promise<S> => {
        if (current !== undefined) {
          throw new Error(
            `step "${name}" started while step "${current}" is still running: steps run one at a time (ADR-004 Phase 0), ` +
              "so the journaled order is the same on every resume",
          );
        }
        if (seen.has(name)) throw new Error(`duplicate step name "${name}" in run "${runId}"`);
        seen.add(name);
        current = name;
        const result = await this.step(runId, seq++, name, body, options);
        current = undefined;
        return result;
      },
    };
    try {
      const result = await workflow(ctx);
      assertJson(result, `the result of run "${runId}"`);
      this.completeRun(runId, result);
      return { status: "completed", runId, result, resumed };
    } catch (error) {
      if (error instanceof PausedError) {
        return { status: "paused", runId, step: error.step, reason: error.reason, resumed };
      }
      const message = error instanceof Error ? error.message : String(error);
      this.failRun(runId, message, current);
      return current === undefined
        ? { status: "failed", runId, error: message }
        : { status: "failed", runId, step: current, error: message };
    }
  }

  private async step<T extends Json>(
    runId: string,
    seq: number,
    name: string,
    body: (ctx: StepContext) => T | Promise<T>,
    options: StepOptions<T>,
  ): Promise<T> {
    const { check, ...rest } = options;
    let decision = this.beginStep(runId, seq, name, { ...rest, check: check !== undefined });
    if (decision.decision === "probe" && check) {
      const probed = await check();
      if (probed !== undefined) assertJson(probed, `the check result of step "${name}"`);
      decision = this.probeResult(runId, name, probed === undefined ? { done: false } : { done: true, result: probed });
    }
    switch (decision.decision) {
      case "replay":
        return decision.result as T;
      case "pause":
        throw new PausedError(name, decision.reason);
      case "probe":
        throw new Error(`step "${name}" needs a probe but has no check`); // unreachable: probe implies check
      case "run": {
        this.fault(name, "after-start");
        let result: T;
        try {
          result = await body({
            attempt: decision.attempt,
            ...(rest.idempotencyKey ? { idempotencyKey: rest.idempotencyKey } : {}),
          });
        } catch (error) {
          this.recordStepError(runId, name, error instanceof Error ? error.message : String(error));
          throw error;
        }
        this.fault(name, "after-body");
        const journaled = (result ?? null) as T;
        this.completeStep(runId, name, journaled);
        this.fault(name, "after-done");
        return journaled;
      }
    }
  }

  // ---------------------------------------------------------------- primitives (also exposed over RPC)

  /** Starts a run, or resumes it. A failed run is resumed (its completed steps replay). */
  beginRun(runId: string): {
    status: RunStatus;
    resumed: boolean;
    result?: Json;
    reason?: string;
    pausedStep?: string;
  } {
    if (!runId) throw new Error("runId must not be empty");
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as RunRow | undefined;
    const now = this.timestamp();
    if (!row) {
      this.db
        .prepare("INSERT INTO runs (id, status, created_at, updated_at) VALUES (?, 'running', ?, ?)")
        .run(runId, now, now);
      this.recordEvent(runId, { type: "run.started", resumed: false });
      return { status: "running", resumed: false };
    }
    if (row.status === "completed") return { status: "completed", resumed: true, result: parse(row.result) };
    if (row.status === "paused") {
      return {
        status: "paused",
        resumed: true,
        ...(row.reason ? { reason: row.reason } : {}),
        ...(row.paused_step ? { pausedStep: row.paused_step } : {}),
      };
    }
    this.db
      .prepare("UPDATE runs SET status = 'running', reason = NULL, paused_step = NULL, updated_at = ? WHERE id = ?")
      .run(now, runId);
    this.recordEvent(runId, { type: "run.started", resumed: true });
    return { status: "running", resumed: true };
  }

  /** Decides what happens when the workflow reaches step `seq` named `name`. */
  beginStep(runId: string, seq: number, name: string, policy: StepPolicy = {}): StepDecision {
    this.requireRunning(runId);
    if (!name) throw new Error("step name must not be empty");
    const atSeq = this.db.prepare("SELECT name FROM steps WHERE run_id = ? AND seq = ?").get(runId, seq) as
      { name: string } | undefined;
    if (atSeq && atSeq.name !== name) throw new NonDeterminismError(runId, seq, atSeq.name, name);
    const row = this.stepRow(runId, name);
    if (row && row.seq !== seq)
      throw new NonDeterminismError(runId, seq, `(step "${name}" was step ${row.seq + 1})`, name);
    if (row?.status === "done") {
      this.recordEvent(runId, { type: "step.replayed", step: name });
      return { decision: "replay", result: parse(row.result) };
    }
    if (row?.status === "started") {
      // Interrupted: the body may or may not have taken effect.
      if (policy.retry === "never") return this.pause(runId, name, "interrupted, and the step has retry: 'never'");
      if (policy.check) return { decision: "probe" };
      if (!policy.readOnly && !policy.idempotencyKey) {
        return this.pause(runId, name, "a state-changing step was interrupted and has no check or idempotencyKey");
      }
    }
    return this.markStarted(runId, seq, name);
  }

  /** The result of a `check` probe after a `probe` decision. */
  probeResult(runId: string, name: string, probe: { done: true; result: Json } | { done: false }): StepDecision {
    this.requireRunning(runId);
    const row = this.stepRow(runId, name);
    if (row?.status !== "started") throw new Error(`step "${name}" of run "${runId}" is not waiting for a probe`);
    if (probe.done) {
      this.completeStep(runId, name, probe.result);
      return { decision: "replay", result: probe.result };
    }
    // The probe says it did not happen: safe to run again.
    return this.markStarted(runId, row.seq, name);
  }

  /** Journals a step's result; must happen before the next step starts. */
  completeStep(runId: string, name: string, result: Json): void {
    assertJson(result, `the result of step "${name}"`);
    const existing = this.stepRow(runId, name);
    const now = this.now();
    const changed = this.db
      .prepare(
        "UPDATE steps SET status = 'done', result = ?, finished_at = ?, last_error = NULL WHERE run_id = ? AND name = ? AND status = 'started'",
      )
      .run(JSON.stringify(result), now.toISOString(), runId, name);
    if (changed.changes !== 1) throw new Error(`step "${name}" of run "${runId}" was not started, or is already done`);
    const durationMs = existing ? elapsedMs(existing.started_at, now) : undefined;
    this.recordEvent(runId, {
      type: "step.completed",
      step: name,
      ...(existing ? { attempt: existing.attempts } : {}),
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    });
  }

  completeRun(runId: string, result: Json): void {
    assertJson(result, `the result of run "${runId}"`);
    const runRow = this.db.prepare("SELECT created_at FROM runs WHERE id = ?").get(runId) as
      { created_at: string } | undefined;
    const now = this.now();
    this.db
      .prepare("UPDATE runs SET status = 'completed', result = ?, reason = NULL, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(result), now.toISOString(), runId);
    const durationMs = runRow ? elapsedMs(runRow.created_at, now) : undefined;
    this.recordEvent(runId, {
      type: "run.completed",
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    });
  }

  failRun(runId: string, error: string, step?: string): void {
    const runRow = this.db.prepare("SELECT created_at FROM runs WHERE id = ?").get(runId) as
      { created_at: string } | undefined;
    const now = this.now();
    const changed = this.db
      .prepare(
        "UPDATE runs SET status = 'failed', reason = ?, paused_step = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      )
      .run(error, step ?? null, now.toISOString(), runId);
    if (changed.changes === 1) {
      const durationMs = runRow ? elapsedMs(runRow.created_at, now) : undefined;
      this.recordEvent(runId, {
        type: "run.failed",
        ...(step ? { step } : {}),
        ...(error ? { error } : {}),
        ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
      });
    }
  }

  recordStepError(runId: string, name: string, error: string): void {
    const existing = this.stepRow(runId, name);
    const now = this.now();
    this.db.prepare("UPDATE steps SET last_error = ? WHERE run_id = ? AND name = ?").run(error, runId, name);
    const durationMs = existing ? elapsedMs(existing.started_at, now) : undefined;
    this.recordEvent(runId, {
      type: "step.failed",
      step: name,
      ...(existing ? { attempt: existing.attempts } : {}),
      ...(error ? { error } : {}),
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    });
  }

  /** Records a structured run event (compact JSON) and increments `model_calls` on `model.called`. */
  recordEvent(runId: string, input: RunEventInput): RunEvent {
    const parsed = RunEventInputSchema.parse(input);
    const stats = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq, COALESCE(MAX(model_calls), 0) AS max_model_calls FROM events WHERE run_id = ?",
      )
      .get(runId) as { max_seq: number; max_model_calls: number };

    const seq = stats.max_seq + 1;
    const modelCalls = stats.max_model_calls + (parsed.type === "model.called" ? 1 : 0);
    const ts = this.timestamp();

    // Strip any undefined optional keys so persisted JSON stays compact.
    const compact: Record<string, unknown> = {
      seq,
      run_id: runId,
      ts,
    };
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== undefined) compact[key] = value;
    }
    compact["model_calls"] = modelCalls;
    const event = compact as unknown as RunEvent;

    this.db
      .prepare("INSERT INTO events (run_id, seq, ts, type, model_calls, payload) VALUES (?, ?, ?, ?, ?, ?)")
      .run(runId, seq, ts, event.type, modelCalls, JSON.stringify(event));

    return event;
  }

  /** A person resolves a paused run; the next `run` continues from there. */
  resolvePause(runId: string, resolution: PauseResolution): void {
    const run = this.db.prepare("SELECT status, paused_step FROM runs WHERE id = ?").get(runId) as
      Pick<RunRow, "status" | "paused_step"> | undefined;
    if (run?.status !== "paused") throw new Error(`run "${runId}" is not paused`);
    if (run.paused_step !== resolution.step) {
      throw new Error(`run "${runId}" is paused at step "${run.paused_step}", not "${resolution.step}"`);
    }
    if ("result" in resolution) {
      assertJson(resolution.result, `the confirmed result of step "${resolution.step}"`);
      this.db
        .prepare("UPDATE steps SET status = 'done', result = ?, finished_at = ? WHERE run_id = ? AND name = ?")
        .run(JSON.stringify(resolution.result), this.timestamp(), runId, resolution.step);
    } else {
      // The person checked that it did not happen: the step may run again.
      this.db.prepare("DELETE FROM steps WHERE run_id = ? AND name = ?").run(runId, resolution.step);
    }
    this.db
      .prepare("UPDATE runs SET status = 'running', reason = NULL, paused_step = NULL, updated_at = ? WHERE id = ?")
      .run(this.timestamp(), runId);
  }

  // ---------------------------------------------------------------- queries

  getRun(runId: string): RunInfo | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as RunRow | undefined;
    return row && toRunInfo(runId, row);
  }

  listRuns(): RunInfo[] {
    const rows = this.db.prepare("SELECT id, * FROM runs ORDER BY created_at, id").all() as unknown as Array<
      RunRow & { id: string }
    >;
    return rows.map((row) => toRunInfo(row.id, row));
  }

  steps(runId: string): StepInfo[] {
    const rows = this.db
      .prepare("SELECT * FROM steps WHERE run_id = ? ORDER BY seq")
      .all(runId) as unknown as StepRow[];
    return rows.map((r) => ({
      runId,
      seq: r.seq,
      name: r.name,
      status: r.status,
      attempts: r.attempts,
      startedAt: r.started_at,
      ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
      ...(r.last_error ? { lastError: r.last_error } : {}),
    }));
  }

  /** Returns all structured run events for `runId` in sequence order. */
  events(runId: string): RunEvent[] {
    const rows = this.db
      .prepare("SELECT payload FROM events WHERE run_id = ? ORDER BY seq")
      .all(runId) as unknown as Array<{ payload: string }>;
    return rows.map((r) => JSON.parse(r.payload) as RunEvent);
  }

  /** Aggregates the stored events for `runId` into a compact summary (including `model_calls`). */
  eventSummary(runId: string): RunEventSummary {
    return summarizeRunEvents(this.events(runId), runId);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }

  // ---------------------------------------------------------------- internals

  private markStarted(runId: string, seq: number, name: string): StepDecision {
    this.fault(name, "before-start");
    this.db
      .prepare(
        `INSERT INTO steps (run_id, seq, name, status, attempts, started_at) VALUES (?, ?, ?, 'started', 1, ?)
         ON CONFLICT (run_id, name) DO UPDATE SET status = 'started', attempts = attempts + 1, started_at = excluded.started_at`,
      )
      .run(runId, seq, name, this.timestamp());
    const attempt = (this.stepRow(runId, name) as StepRow).attempts;
    this.recordEvent(runId, { type: "step.started", step: name, attempt });
    return { decision: "run", attempt };
  }

  private pause(runId: string, step: string, reason: string): StepDecision {
    const runRow = this.db.prepare("SELECT created_at FROM runs WHERE id = ?").get(runId) as
      { created_at: string } | undefined;
    const now = this.now();
    this.db
      .prepare("UPDATE runs SET status = 'paused', reason = ?, paused_step = ?, updated_at = ? WHERE id = ?")
      .run(reason, step, now.toISOString(), runId);
    const durationMs = runRow ? elapsedMs(runRow.created_at, now) : undefined;
    this.recordEvent(runId, { type: "step.paused", step, error: reason });
    this.recordEvent(runId, {
      type: "run.paused",
      step,
      error: reason,
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    });
    return { decision: "pause", reason };
  }

  private requireRunning(runId: string): void {
    const row = this.db.prepare("SELECT status FROM runs WHERE id = ?").get(runId) as { status: RunStatus } | undefined;
    if (!row) throw new Error(`run "${runId}" was never begun`);
    if (row.status !== "running") throw new Error(`run "${runId}" is ${row.status}, not running`);
  }

  private stepRow(runId: string, name: string): StepRow | undefined {
    return this.db.prepare("SELECT * FROM steps WHERE run_id = ? AND name = ?").get(runId, name) as StepRow | undefined;
  }

  private timestamp(): string {
    return this.now().toISOString();
  }
}

function parse(text: string | null): Json {
  return text === null ? null : (JSON.parse(text) as Json);
}

function elapsedMs(startedIso: string, finished: Date): number {
  const start = Date.parse(startedIso);
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, finished.getTime() - start);
}

function toRunInfo(runId: string, row: RunRow): RunInfo {
  return {
    runId,
    status: row.status,
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.paused_step && row.status === "paused" ? { pausedStep: row.paused_step } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
