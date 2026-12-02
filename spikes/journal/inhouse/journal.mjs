// Minimal in-house step journal for the Phase 0 subset of ADR-004, on Node's built-in SQLite.
// Zero dependencies. Semantics:
//   - A step's "started" marker is committed before its body runs; its result is committed
//     before the next step starts.
//   - On resume, a completed step returns its journaled result without running.
//   - A step that started but never finished ("interrupted") is handled by its options:
//       readOnly: true        -> safe to run again
//       check: () => value    -> probe first; a non-undefined value marks the step done
//                                with that value, otherwise the body runs again
//       idempotencyKey: "..." -> run again with the same key (the target dedups)
//       none of the above     -> state-changing and unprotected: the run PAUSES for a person
//   - retry: "never" forces a pause on interruption even if a check exists.
// A crashPoint hook lets the test harness kill the process at exact points.

import { DatabaseSync } from "node:sqlite";

export class PausedError extends Error {
  constructor(step, reason) {
    super(`run paused at step "${step}": ${reason}`);
    this.step = step;
    this.reason = reason;
  }
}

export class Journal {
  constructor(path, { crashPoint = () => {} } = {}) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS runs  (id TEXT PRIMARY KEY, status TEXT NOT NULL, reason TEXT);
      CREATE TABLE IF NOT EXISTS steps (
        run_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
        result TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (run_id, name));
    `);
    this.crashPoint = crashPoint;
  }

  async run(runId, workflow) {
    const existing = this.db.prepare("SELECT status FROM runs WHERE id = ?").get(runId);
    if (existing?.status === "completed") return { status: "completed", resumed: true };
    if (existing?.status === "paused") return { status: "paused", resumed: true };
    if (!existing) this.db.prepare("INSERT INTO runs (id, status) VALUES (?, 'running')").run(runId);

    const seen = new Set();
    const ctx = {
      step: (name, fn, opts = {}) => {
        if (seen.has(name)) throw new Error(`duplicate step name "${name}" in one run`);
        seen.add(name);
        return this.#step(runId, name, fn, opts);
      },
    };
    try {
      const result = await workflow(ctx);
      this.db.prepare("UPDATE runs SET status = 'completed' WHERE id = ?").run(runId);
      return { status: "completed", result };
    } catch (e) {
      if (e instanceof PausedError) {
        this.db.prepare("UPDATE runs SET status = 'paused', reason = ? WHERE id = ?").run(e.message, runId);
        return { status: "paused", step: e.step, reason: e.reason };
      }
      throw e;
    }
  }

  async #step(runId, name, fn, opts) {
    const row = this.db.prepare("SELECT status, result FROM steps WHERE run_id = ? AND name = ?").get(runId, name);
    if (row?.status === "done") return JSON.parse(row.result);

    if (row?.status === "started") {
      // Interrupted: the body may or may not have taken effect.
      if (opts.retry === "never") throw new PausedError(name, "interrupted and retry is 'never'");
      if (opts.check) {
        const probed = await opts.check();
        if (probed !== undefined) {
          this.#done(runId, name, probed);
          return probed;
        }
        // The probe says it did not happen: safe to run again.
      } else if (!opts.readOnly && !opts.idempotencyKey) {
        throw new PausedError(name, "state-changing step was interrupted and has no check or idempotencyKey");
      }
    }

    this.crashPoint(name, "before-start");
    this.db
      .prepare(
        `INSERT INTO steps (run_id, name, status, attempts) VALUES (?, ?, 'started', 1)
         ON CONFLICT (run_id, name) DO UPDATE SET attempts = attempts + 1`,
      )
      .run(runId, name);
    this.crashPoint(name, "after-start");
    const result = (await fn({ idempotencyKey: opts.idempotencyKey })) ?? null;
    this.crashPoint(name, "after-body");
    this.#done(runId, name, result);
    this.crashPoint(name, "after-done");
    return result;
  }

  #done(runId, name, result) {
    this.db
      .prepare("UPDATE steps SET status = 'done', result = ? WHERE run_id = ? AND name = ?")
      .run(JSON.stringify(result), runId, name);
  }

  attempts(runId) {
    return Object.fromEntries(
      this.db
        .prepare("SELECT name, attempts FROM steps WHERE run_id = ?")
        .all(runId)
        .map((r) => [r.name, r.attempts]),
    );
  }
}
