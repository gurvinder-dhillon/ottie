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

import { hostname } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { RunEventInputSchema, RunIdentitySchema, summarizeRunEvents } from "@taskwright/protocol";
import type { RunEvent, RunEventInput, RunEventSummary, RunIdentity } from "@taskwright/protocol";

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
  /** Who and what the run belongs to (ADR-007 §2.4). Absent for runs journaled before PH0-T23. */
  readonly identity?: RunIdentity;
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
  /** How long a run's lease lasts without renewal (default 30 s). A live owner renews it every third of that. */
  readonly leaseMs?: number;
  /** How long to wait for another process's SQLite lock before failing (default 10 s). */
  readonly busyTimeoutMs?: number;
  /** Who this journal is, for leases. Defaults to this host and process; tests may set another host. */
  readonly owner?: { readonly host: string; readonly pid: number };
}

/** Another live worker owns this run; this process must not run its steps. */
export class RunLeasedError extends Error {
  constructor(
    readonly runId: string,
    readonly owner: { readonly host: string; readonly pid: number },
    readonly leaseUntil: string,
  ) {
    super(
      `run "${runId}" is being run by process ${owner.pid} on ${owner.host} (lease until ${leaseUntil}); ` +
        "only one worker may run a run at a time",
    );
    this.name = "RunLeasedError";
  }
}

/** This process lost its lease (it expired and another worker took the run over); it must stop writing. */
/** Filters for `listRuns` (ADR-007 §2.3: run queries on the executor contract). */
export interface RunFilter {
  readonly project?: string;
  readonly environment?: string;
  readonly flowId?: string;
  readonly status?: RunStatus;
  /** What started the run, e.g. `"flow"` for child runs (PH1-T37). */
  readonly triggerKind?: string;
  /** The trigger's id; for a child run, its parent's run id. */
  readonly triggerId?: string;
  /** Inclusive lower bound on `createdAt` (ISO-8601 timestamp). */
  readonly since?: string;
  /** Inclusive upper bound on `createdAt` (ISO-8601 timestamp). */
  readonly until?: string;
  /** Maximum number of runs to return (non-negative integer). */
  readonly limit?: number;
}

/** A run was resumed under a different project, environment or flow from the one it started with. */
export class RunIdentityMismatchError extends Error {
  constructor(runId: string, field: string, journaled: string, given: string) {
    super(
      `run "${runId}" belongs to ${field} "${journaled}" but was resumed as ${field} "${given}"; ` +
        "a run keeps its project, environment and flow for its whole life",
    );
    this.name = "RunIdentityMismatchError";
  }
}

export class LeaseLostError extends Error {
  constructor(readonly runId: string) {
    super(`this worker no longer owns run "${runId}": its lease expired and another worker took it over`);
    this.name = "LeaseLostError";
  }
}

/**
 * Thrown by a step body to pause the run at that step instead of failing it, for example because a child run it
 * waits on is paused (PH1-T37). The step stays unfinished; a person resolves the pause like any other.
 */
export class PauseRequestError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "PauseRequestError";
  }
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

const SCHEMA_VERSION = 4;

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
  owner_id: string | null;
  owner_host: string | null;
  owner_pid: number | null;
  lease_until: string | null;
  project: string | null;
  environment: string | null;
  flow_id: string | null;
  flow_version: string | null;
  trigger_kind: string | null;
  trigger_id: string | null;
  worker_id: string | null;
  worker_host: string | null;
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
  private readonly leaseMs: number;
  private readonly ownerId = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  private readonly ownerHost: string;
  private readonly ownerPid: number;
  /** Heartbeats for the runs this journal currently owns. */
  private readonly heartbeats = new Map<string, NodeJS.Timeout>();

  constructor(path: string, options: JournalOptions = {}) {
    this.db = new DatabaseSync(path);
    this.fault = options.faultInjection ?? (() => {});
    this.now = options.now ?? (() => new Date());
    this.leaseMs = options.leaseMs ?? 30_000;
    this.ownerHost = options.owner?.host ?? hostname();
    this.ownerPid = options.owner?.pid ?? process.pid;
    // Wait for other processes' locks instead of failing at once (several workers share one journal file).
    const busyTimeoutMs = Math.max(0, Math.floor(options.busyTimeoutMs ?? 10_000));
    this.db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > SCHEMA_VERSION) {
      this.db.close();
      throw new Error(
        `journal ${path} has schema version ${version}; this version of Taskwright reads ${SCHEMA_VERSION}`,
      );
    }
    // Switching a new file to WAL can report "busy" at once, without honouring busy_timeout, when several
    // processes open it together; setup is retried until the busy timeout instead.
    retryWhileBusy(busyTimeoutMs, () =>
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;"),
    );
    // The schema is created inside a write transaction taken up front, so processes opening a new journal at the
    // same time wait for each other instead of failing on a lock upgrade.
    retryWhileBusy(busyTimeoutMs, () => this.transaction(() => this.createSchema()));
  }

  private createSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'paused', 'failed')),
        reason TEXT,
        paused_step TEXT,
        result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        owner_id TEXT,
        owner_host TEXT,
        owner_pid INTEGER,
        lease_until TEXT,
        project TEXT,
        environment TEXT,
        flow_id TEXT,
        flow_version TEXT,
        trigger_kind TEXT,
        trigger_id TEXT,
        worker_id TEXT,
        worker_host TEXT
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
    `);
    // Version 2 journals have no lease columns, and version 3 journals no identity columns.
    const columns = new Set(
      (this.db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const [column, type] of [
      ["owner_id", "TEXT"],
      ["owner_host", "TEXT"],
      ["owner_pid", "INTEGER"],
      ["lease_until", "TEXT"],
      ["project", "TEXT"],
      ["environment", "TEXT"],
      ["flow_id", "TEXT"],
      ["flow_version", "TEXT"],
      ["trigger_kind", "TEXT"],
      ["trigger_id", "TEXT"],
      ["worker_id", "TEXT"],
      ["worker_host", "TEXT"],
    ] as const) {
      if (!columns.has(column)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${column} ${type}`);
    }
    this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    this.db.exec("CREATE INDEX IF NOT EXISTS runs_by_identity ON runs (project, environment, status)");
  }

  /** Runs `fn` in a write transaction taken up front (BEGIN IMMEDIATE), so concurrent writers queue. */
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // ---------------------------------------------------------------- high-level API

  /**
   * Runs (or resumes) a workflow. Completed steps replay their journaled results; the run ends completed,
   * paused (an unprotected state-changing step was interrupted) or failed (a step or the workflow threw).
   */
  async run<T extends Json>(
    runId: string,
    workflow: Workflow<T>,
    options: { readonly identity?: RunIdentity } = {},
  ): Promise<RunOutcome<T>> {
    const begun = this.beginRun(runId, options.identity);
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
          if (error instanceof PauseRequestError) {
            this.pause(runId, name, error.reason);
            throw new PausedError(name, error.reason);
          }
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
  beginRun(
    runId: string,
    identity?: RunIdentity,
  ): {
    status: RunStatus;
    resumed: boolean;
    result?: Json;
    reason?: string;
    pausedStep?: string;
  } {
    if (!runId) throw new Error("runId must not be empty");
    if (identity) RunIdentitySchema.parse(identity);
    // Reading the run and taking its lease are one transaction: two workers can never both take it.
    const begun = this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as RunRow | undefined;
      const now = this.timestamp();
      const leaseUntil = new Date(this.now().getTime() + this.leaseMs).toISOString();
      if (!row) {
        this.db
          .prepare(
            `INSERT INTO runs (id, status, created_at, updated_at, owner_id, owner_host, owner_pid, lease_until,
               project, environment, flow_id, flow_version, trigger_kind, trigger_id, worker_id, worker_host)
             VALUES (?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            runId,
            now,
            now,
            this.ownerId,
            this.ownerHost,
            this.ownerPid,
            leaseUntil,
            identity?.project ?? null,
            identity?.environment ?? null,
            identity?.flow.id ?? null,
            identity?.flow.version ?? null,
            identity?.trigger.kind ?? null,
            identity?.trigger.id ?? null,
            identity?.worker.id ?? null,
            identity?.worker.host ?? null,
          );
        return { row, resumed: false };
      }
      if (identity) this.assertSameIdentity(runId, row, identity);
      if (row.status === "completed" || row.status === "paused") return { row, resumed: true };
      this.assertLeaseFree(runId, row);
      if (identity) {
        // A run keeps its project, environment, flow and trigger; the worker is whoever runs it now.
        this.db
          .prepare(
            `UPDATE runs SET worker_id = ?, worker_host = ?,
               project = COALESCE(project, ?), environment = COALESCE(environment, ?), flow_id = COALESCE(flow_id, ?),
               flow_version = COALESCE(flow_version, ?), trigger_kind = COALESCE(trigger_kind, ?),
               trigger_id = COALESCE(trigger_id, ?)
             WHERE id = ?`,
          )
          .run(
            identity.worker.id,
            identity.worker.host,
            identity.project,
            identity.environment,
            identity.flow.id,
            identity.flow.version,
            identity.trigger.kind,
            identity.trigger.id ?? null,
            runId,
          );
      }
      this.db
        .prepare(
          `UPDATE runs SET status = 'running', reason = NULL, paused_step = NULL, updated_at = ?,
             owner_id = ?, owner_host = ?, owner_pid = ?, lease_until = ? WHERE id = ?`,
        )
        .run(now, this.ownerId, this.ownerHost, this.ownerPid, leaseUntil, runId);
      return { row, resumed: true };
    });
    const row = begun.row;
    if (!row) {
      this.startHeartbeat(runId);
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
    this.startHeartbeat(runId);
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
    this.requireOwner(runId);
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
    this.requireOwner(runId);
    const runRow = this.db.prepare("SELECT created_at FROM runs WHERE id = ?").get(runId) as
      { created_at: string } | undefined;
    const now = this.now();
    this.db
      .prepare(
        `UPDATE runs SET status = 'completed', result = ?, reason = NULL, updated_at = ?,
           owner_id = NULL, owner_host = NULL, owner_pid = NULL, lease_until = NULL WHERE id = ?`,
      )
      .run(JSON.stringify(result), now.toISOString(), runId);
    this.stopHeartbeat(runId);
    const durationMs = runRow ? elapsedMs(runRow.created_at, now) : undefined;
    this.recordEvent(runId, {
      type: "run.completed",
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    });
  }

  failRun(runId: string, error: string, step?: string): void {
    this.stopHeartbeat(runId);
    const runRow = this.db.prepare("SELECT created_at FROM runs WHERE id = ?").get(runId) as
      { created_at: string } | undefined;
    const now = this.now();
    const changed = this.db
      .prepare(
        `UPDATE runs SET status = 'failed', reason = ?, paused_step = ?, updated_at = ?,
           owner_id = NULL, owner_host = NULL, owner_pid = NULL, lease_until = NULL
         WHERE id = ? AND status = 'running' AND owner_id = ?`,
      )
      // Only the owner may fail the run: a worker that lost its lease must not overwrite the new owner's state.
      .run(error, step ?? null, now.toISOString(), runId, this.ownerId);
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
    const who = this.db.prepare("SELECT project, environment, flow_id FROM runs WHERE id = ?").get(runId) as
      Pick<RunRow, "project" | "environment" | "flow_id"> | undefined;
    if (who?.project) compact["project"] = who.project;
    if (who?.environment) compact["environment"] = who.environment;
    if (who?.flow_id) compact["flow_id"] = who.flow_id;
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

  /** The journaled result of a completed step, e.g. `$input` (a run's input), or `undefined`. */
  stepResult(runId: string, name: string): Json | undefined {
    const row = this.db
      .prepare("SELECT result FROM steps WHERE run_id = ? AND name = ? AND status = 'done'")
      .get(runId, name) as { result: string | null } | undefined;
    return row ? parse(row.result) : undefined;
  }

  getRun(runId: string): RunInfo | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as RunRow | undefined;
    return row && toRunInfo(runId, row);
  }

  listRuns(filter: RunFilter = {}): RunInfo[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    for (const [column, value] of [
      ["project", filter.project],
      ["environment", filter.environment],
      ["flow_id", filter.flowId],
      ["status", filter.status],
      ["trigger_kind", filter.triggerKind],
      ["trigger_id", filter.triggerId],
    ] as const) {
      if (value !== undefined) {
        where.push(`${column} = ?`);
        args.push(value);
      }
    }
    if (filter.since !== undefined) {
      const ms = Date.parse(filter.since);
      if (Number.isNaN(ms)) {
        throw new Error(`invalid "since" timestamp: "${filter.since}"`);
      }
      where.push("created_at >= ?");
      args.push(new Date(ms).toISOString());
    }
    if (filter.until !== undefined) {
      const ms = Date.parse(filter.until);
      if (Number.isNaN(ms)) {
        throw new Error(`invalid "until" timestamp: "${filter.until}"`);
      }
      where.push("created_at <= ?");
      args.push(new Date(ms).toISOString());
    }
    let limitClause = "";
    if (filter.limit !== undefined) {
      if (!Number.isInteger(filter.limit) || filter.limit < 0) {
        throw new Error(`invalid "limit": expected a non-negative integer, got ${String(filter.limit)}`);
      }
      limitClause = " LIMIT ?";
      args.push(filter.limit);
    }
    const sql = `SELECT id, * FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id${limitClause}`;
    const rows = this.db.prepare(sql).all(...args) as unknown as Array<RunRow & { id: string }>;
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
    for (const timer of this.heartbeats.values()) clearInterval(timer);
    this.heartbeats.clear();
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
      .prepare(
        `UPDATE runs SET status = 'paused', reason = ?, paused_step = ?, updated_at = ?,
           owner_id = NULL, owner_host = NULL, owner_pid = NULL, lease_until = NULL WHERE id = ?`,
      )
      .run(reason, step, now.toISOString(), runId);
    this.stopHeartbeat(runId);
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
    const row = this.db.prepare("SELECT status, owner_id FROM runs WHERE id = ?").get(runId) as
      { status: RunStatus; owner_id: string | null } | undefined;
    if (!row) throw new Error(`run "${runId}" was never begun`);
    if (row.status !== "running") throw new Error(`run "${runId}" is ${row.status}, not running`);
    if (row.owner_id !== this.ownerId) throw new LeaseLostError(runId);
  }

  /** Throws unless this journal still owns the run's lease. */
  private requireOwner(runId: string): void {
    const row = this.db.prepare("SELECT owner_id FROM runs WHERE id = ?").get(runId) as
      { owner_id: string | null } | undefined;
    if (!row) throw new Error(`run "${runId}" was never begun`);
    if (row.owner_id !== this.ownerId) throw new LeaseLostError(runId);
  }

  private assertSameIdentity(runId: string, row: RunRow, identity: RunIdentity): void {
    for (const [field, journaled, given] of [
      ["project", row.project, identity.project],
      ["environment", row.environment, identity.environment],
      ["flow", row.flow_id, identity.flow.id],
    ] as const) {
      if (journaled !== null && journaled !== given) throw new RunIdentityMismatchError(runId, field, journaled, given);
    }
  }

  /**
   * A run's lease is free when nobody holds it, when we hold it, when its owner on this machine has died (so a
   * crashed worker is taken over at once), or when an owner on another machine let it expire. An owner on this
   * machine that is alive keeps its run even if a blocked event loop delayed its heartbeat.
   */
  private assertLeaseFree(runId: string, row: RunRow): void {
    if (row.owner_id === null || row.owner_id === this.ownerId) return;
    if (row.owner_host === this.ownerHost) {
      if (row.owner_pid === null || !isProcessAlive(row.owner_pid)) return;
    } else if (row.lease_until === null || Date.parse(row.lease_until) <= this.now().getTime()) {
      return;
    }
    throw new RunLeasedError(
      runId,
      { host: row.owner_host ?? "unknown", pid: row.owner_pid ?? 0 },
      row.lease_until ?? "unknown",
    );
  }

  private startHeartbeat(runId: string): void {
    this.stopHeartbeat(runId);
    const timer = setInterval(
      () => {
        if (this.closed) return;
        const renewed = this.db
          .prepare("UPDATE runs SET lease_until = ? WHERE id = ? AND owner_id = ?")
          .run(new Date(this.now().getTime() + this.leaseMs).toISOString(), runId, this.ownerId);
        if (renewed.changes === 0) this.stopHeartbeat(runId); // lost or released: the next write throws
      },
      Math.max(10, Math.floor(this.leaseMs / 3)),
    );
    timer.unref(); // never keeps the process alive
    this.heartbeats.set(runId, timer);
  }

  private stopHeartbeat(runId: string): void {
    const timer = this.heartbeats.get(runId);
    if (timer) clearInterval(timer);
    this.heartbeats.delete(runId);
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

function identityOf(row: RunRow): RunIdentity | undefined {
  if (!row.project || !row.environment || !row.flow_id || !row.flow_version || !row.trigger_kind) return undefined;
  return {
    project: row.project,
    environment: row.environment,
    flow: { id: row.flow_id, version: row.flow_version },
    trigger: { kind: row.trigger_kind, ...(row.trigger_id ? { id: row.trigger_id } : {}) },
    worker: { id: row.worker_id ?? "unknown", host: row.worker_host ?? "unknown" },
  };
}

function toRunInfo(runId: string, row: RunRow): RunInfo {
  const identity = identityOf(row);
  return {
    runId,
    status: row.status,
    ...(identity ? { identity } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.paused_step && row.status === "paused" ? { pausedStep: row.paused_step } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Whether a process with this pid exists (EPERM means it exists but belongs to someone else). */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Runs `fn`, retrying with a short back-off while SQLite reports the database as busy, up to `timeoutMs`. */
function retryWhileBusy<T>(timeoutMs: number, fn: () => T): T {
  const deadline = Date.now() + timeoutMs;
  for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
    try {
      return fn();
    } catch (error) {
      const busy = (error as { errcode?: number }).errcode === 5 || /database is locked/.test(String(error));
      if (!busy || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); // synchronous sleep: the constructor is sync
    }
  }
}
