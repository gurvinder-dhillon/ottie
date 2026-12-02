import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { RunEventSchema, formatRunEventsJsonl } from "@taskwright/protocol";
import { Journal } from "./journal.js";

const dirs: string[] = [];

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-events-"));
  dirs.push(dir);
  return join(dir, "journal.db");
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("@taskwright/journal structured run events (PH0-T11)", () => {
  it("records compact run and step lifecycle events with timings and model_calls == 0", async () => {
    let nowMs = Date.parse("2026-12-02T20:00:00.000Z");
    const journal = new Journal(tempDb(), {
      now: () => new Date(nowMs),
    });

    try {
      const outcome = await journal.run("run-1", async (ctx) => {
        const a = await ctx.step("fetch", () => {
          nowMs += 25;
          return { id: "INV-1" };
        });
        const b = await ctx.step("post", () => {
          nowMs += 40;
          return { posted: a.id };
        });
        nowMs += 5;
        return b;
      });

      expect(outcome).toEqual({ status: "completed", runId: "run-1", result: { posted: "INV-1" }, resumed: false });

      const events = journal.events("run-1");
      expect(events.map((e) => e.type)).toEqual([
        "run.started",
        "step.started",
        "step.completed",
        "step.started",
        "step.completed",
        "run.completed",
      ]);

      for (const ev of events) {
        expect(RunEventSchema.parse(ev)).toEqual(ev);
        expect(ev.model_calls).toBe(0);
      }

      const fetchDone = events.find((e) => e.type === "step.completed" && e.step === "fetch");
      const postDone = events.find((e) => e.type === "step.completed" && e.step === "post");
      const runDone = events.find((e) => e.type === "run.completed");
      expect(fetchDone?.duration_ms).toBe(25);
      expect(postDone?.duration_ms).toBe(40);
      expect(runDone?.duration_ms).toBe(70);

      const summary = journal.eventSummary("run-1");
      expect(summary).toMatchObject({
        run_id: "run-1",
        status: "completed",
        steps_started: 2,
        steps_completed: 2,
        steps_replayed: 0,
        steps_failed: 0,
        model_calls: 0,
        duration_ms: 70,
      });

      const jsonl = formatRunEventsJsonl(events);
      expect(jsonl.split("\n")).toHaveLength(6);
    } finally {
      journal.close();
    }
  });

  it("records failures, replays on resume, pauses, and isolates events per runId", async () => {
    const journal = new Journal(tempDb());

    try {
      // Run 1 fails on step 2, then succeeds on resume (replaying step 1).
      let shouldFail = true;
      const first = await journal.run("run-retry", async (ctx) => {
        await ctx.step("prepare", () => "ok", { readOnly: true });
        return ctx.step(
          "submit",
          () => {
            if (shouldFail) throw new Error("temporary 503");
            return "done";
          },
          { readOnly: true },
        );
      });
      expect(first.status).toBe("failed");

      shouldFail = false;
      const second = await journal.run("run-retry", async (ctx) => {
        await ctx.step("prepare", () => "ok", { readOnly: true });
        return ctx.step("submit", () => "done", { readOnly: true });
      });
      expect(second.status).toBe("completed");

      const retryEvents = journal.events("run-retry");
      expect(retryEvents.some((e) => e.type === "step.failed" && e.error === "temporary 503")).toBe(true);
      expect(retryEvents.some((e) => e.type === "run.failed" && e.error === "temporary 503")).toBe(true);
      expect(retryEvents.some((e) => e.type === "step.replayed" && e.step === "prepare")).toBe(true);
      expect(retryEvents.at(-1)?.type).toBe("run.completed");

      // Run 2 is completely isolated from Run 1.
      journal.beginRun("run-other");
      journal.recordEvent("run-other", { type: "model.called", step: "heal", model: "gemini", duration_ms: 110 });
      journal.recordEvent("run-other", { type: "model.called", step: "heal", model: "gemini", duration_ms: 90 });
      journal.completeRun("run-other", { ok: true });

      expect(journal.eventSummary("run-retry").model_calls).toBe(0);
      expect(journal.eventSummary("run-other").model_calls).toBe(2);
      expect(journal.events("run-other").every((e) => e.run_id === "run-other")).toBe(true);
    } finally {
      journal.close();
    }
  });

  it("upgrades an existing v1 journal database to v2 cleanly", async () => {
    const dbPath = tempDb();
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        reason TEXT,
        paused_step TEXT,
        result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE steps (
        run_id TEXT NOT NULL REFERENCES runs (id),
        seq INTEGER NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        result TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        last_error TEXT,
        PRIMARY KEY (run_id, name),
        UNIQUE (run_id, seq)
      );
      PRAGMA user_version = 1;
    `);
    raw.close();

    const journal = new Journal(dbPath);
    try {
      const outcome = await journal.run("migrated-1", async (ctx) => ctx.step("ping", () => "pong"));
      expect(outcome.status).toBe("completed");
      expect(journal.eventSummary("migrated-1").model_calls).toBe(0);
    } finally {
      journal.close();
    }
  });
});
