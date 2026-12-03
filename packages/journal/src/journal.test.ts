import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import {
  EXECUTOR_CONTRACT_VERSION,
  EXECUTOR_SERVICE,
  Journal,
  getExecutor,
  JournalValueError,
  NonDeterminismError,
  assertJson,
  journalExecutorPlugin,
} from "./index.js";
import type { Json, WorkflowContext } from "./index.js";

// PH0-T05: the Phase 0 subset of ADR-004 on node:sqlite.

const dirs: string[] = [];
const open: Journal[] = [];
afterEach(() => {
  while (open.length) open.pop()?.close();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-test-"));
  dirs.push(dir);
  return join(dir, "journal.db");
}

function journalAt(path: string): Journal {
  const j = new Journal(path);
  open.push(j);
  return j;
}

/** Simulates a crash: the step's started marker is committed, then the process "dies" (the body throws Kill). */
class Kill extends Error {}

describe("Journal", () => {
  it("journals each result before the next step, and replays results on resume without running", async () => {
    const path = dbPath();
    const ran: string[] = [];
    const wf = async (ctx: WorkflowContext) => {
      const a = await ctx.step("a", () => (ran.push("a"), { n: 1 }), { readOnly: true });
      const b = await ctx.step("b", () => (ran.push("b"), a.n + 1), { readOnly: true });
      return [a, b] as Json;
    };
    const first = await journalAt(path).run("r1", wf);
    expect(first).toEqual({ status: "completed", runId: "r1", result: [{ n: 1 }, 2], resumed: false });
    const again = await journalAt(path).run("r1", wf);
    expect(again).toMatchObject({ status: "completed", result: [{ n: 1 }, 2], resumed: true });
    expect(ran).toEqual(["a", "b"]);
  });

  it("re-runs a read-only step that was interrupted, and an idempotent one with the same key", async () => {
    const path = dbPath();
    const seen: Array<{ name: string; attempt: number; key?: string }> = [];
    let crash = true;
    const wf = async (ctx: WorkflowContext) => {
      await ctx.step(
        "read",
        (c) => {
          seen.push({ name: "read", attempt: c.attempt });
          if (crash) throw new Kill();
          return 1;
        },
        { readOnly: true },
      );
      await ctx.step(
        "notify",
        (c) => (
          seen.push({ name: "notify", attempt: c.attempt, ...(c.idempotencyKey ? { key: c.idempotencyKey } : {}) }),
          true
        ),
        {
          idempotencyKey: "k-1",
        },
      );
      return null;
    };
    expect(await journalAt(path).run("r", wf)).toMatchObject({ status: "failed", step: "read" });
    crash = false;
    expect(await journalAt(path).run("r", wf)).toMatchObject({ status: "completed", resumed: true });
    expect(seen).toEqual([
      { name: "read", attempt: 1 },
      { name: "read", attempt: 2 },
      { name: "notify", attempt: 1, key: "k-1" },
    ]);
  });

  it("pauses an interrupted state-changing step without check or key, and never runs it again by itself", async () => {
    const path = dbPath();
    let payments = 0;
    let crash = true;
    const wf = async (ctx: WorkflowContext) => {
      await ctx.step("pay", () => {
        payments++;
        if (crash) throw new Kill();
        return { paid: 100 };
      });
      return "done";
    };
    await journalAt(path).run("r", wf);
    crash = false;
    const paused = await journalAt(path).run("r", wf);
    expect(paused).toMatchObject({
      status: "paused",
      step: "pay",
      reason: expect.stringMatching(/no check or idempotencyKey/),
    });
    expect(await journalAt(path).run("r", wf)).toMatchObject({ status: "paused", resumed: true });
    expect(payments).toBe(1);
    expect(journalAt(path).getRun("r")).toMatchObject({ status: "paused", pausedStep: "pay" });
  });

  it("a person resolves a pause: confirm the result, or allow the step to run again", async () => {
    const pay = (counter: { n: number }, crash: { on: boolean }) => async (ctx: WorkflowContext) =>
      ctx.step("pay", () => {
        counter.n++;
        if (crash.on) throw new Kill();
        return { paid: counter.n };
      });

    const confirmed = dbPath();
    const c1 = { n: 0 };
    const k1 = { on: true };
    await journalAt(confirmed).run("r", pay(c1, k1));
    k1.on = false;
    await journalAt(confirmed).run("r", pay(c1, k1));
    expect(() => journalAt(confirmed).resolvePause("r", { step: "other", result: null })).toThrow(
      /paused at step "pay"/,
    );
    journalAt(confirmed).resolvePause("r", { step: "pay", result: { paid: 1, confirmedBy: "a person" } });
    expect(await journalAt(confirmed).run("r", pay(c1, k1))).toMatchObject({
      status: "completed",
      result: { paid: 1, confirmedBy: "a person" },
    });
    expect(c1.n).toBe(1);

    const rerun = dbPath();
    const c2 = { n: 0 };
    const k2 = { on: true };
    await journalAt(rerun).run("r", pay(c2, k2));
    k2.on = false;
    await journalAt(rerun).run("r", pay(c2, k2));
    journalAt(rerun).resolvePause("r", { step: "pay", rerun: true });
    expect(await journalAt(rerun).run("r", pay(c2, k2))).toMatchObject({ status: "completed", result: { paid: 2 } });
    expect(() => journalAt(rerun).resolvePause("r", { step: "pay", rerun: true })).toThrow(/is not paused/);
  });

  it("runs check before a retry: a value marks the step done; undefined runs the body again", async () => {
    for (const alreadyPosted of [true, false]) {
      const path = dbPath();
      let posts = 0;
      let crash = true;
      const wf = async (ctx: WorkflowContext) =>
        ctx.step(
          "post",
          () => {
            posts++;
            if (crash) throw new Kill();
            return { posted: "by-body" };
          },
          { check: () => (alreadyPosted ? { posted: "by-check" } : undefined) },
        );
      await journalAt(path).run("r", wf);
      crash = false;
      const outcome = await journalAt(path).run("r", wf);
      expect(outcome).toMatchObject({
        status: "completed",
        result: { posted: alreadyPosted ? "by-check" : "by-body" },
      });
      expect(posts).toBe(alreadyPosted ? 1 : 2);
    }
  });

  it("retry: 'never' pauses an interrupted step even when it has a check", async () => {
    const path = dbPath();
    let crash = true;
    const wf = async (ctx: WorkflowContext) =>
      ctx.step(
        "wire",
        () => {
          if (crash) throw new Kill();
          return 1;
        },
        { retry: "never", check: () => 1, idempotencyKey: "k" },
      );
    await journalAt(path).run("r", wf);
    crash = false;
    expect(await journalAt(path).run("r", wf)).toMatchObject({
      status: "paused",
      reason: expect.stringMatching(/retry: 'never'/),
    });
  });

  it("refuses non-deterministic workflows, duplicate step names and parallel steps", async () => {
    const path = dbPath();
    let first = true;
    await journalAt(path).run("r", async (ctx) => {
      await ctx.step(first ? "a" : "b", () => 1, { readOnly: true });
      throw new Kill();
    });
    first = false;
    const changed = await journalAt(path).run("r", async (ctx) =>
      ctx.step(first ? "a" : "b", () => 1, { readOnly: true }),
    );
    expect(changed).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/not deterministic: step 1 was "a"/),
    });
    expect(new NonDeterminismError("r", 0, "a", "b").name).toBe("NonDeterminismError");

    const dup = await journalAt(dbPath()).run("r", async (ctx) => {
      await ctx.step("a", () => 1, { readOnly: true });
      return ctx.step("a", () => 2, { readOnly: true });
    });
    expect(dup).toMatchObject({ status: "failed", error: expect.stringMatching(/duplicate step name "a"/) });

    const parallel = await journalAt(dbPath()).run("r", async (ctx) => {
      await Promise.all([
        ctx.step("x", async () => 1, { readOnly: true }),
        ctx.step("y", async () => 2, { readOnly: true }),
      ]);
      return null;
    });
    expect(parallel).toMatchObject({ status: "failed", error: expect.stringMatching(/one at a time/) });
  });

  it("only journals plain JSON, and says where the problem is", async () => {
    expect(() => assertJson({ a: [1, { b: new Date() }] })).toThrow(/at \$\.a\[1\]\.b: an instance of Date/);
    expect(() => assertJson({ a: undefined })).toThrow(/\$\.a: undefined/);
    expect(() => assertJson(Number.NaN)).toThrow(/finite/);
    expect(() => assertJson(() => 1)).toThrow(/a function/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => assertJson(cyclic)).toThrow(/circular/);
    expect(() => assertJson({ ok: [1, "x", null, true, { deep: [] }] })).not.toThrow();

    const outcome = await journalAt(dbPath()).run("r", async (ctx) =>
      ctx.step("bad", () => new Map() as unknown as Json, { readOnly: true }),
    );
    expect(outcome).toMatchObject({ status: "failed", error: expect.stringMatching(/not journalable/) });
    expect(new JournalValueError("x", "$", "y")).toBeInstanceOf(Error);
    // A step that returns nothing journals null.
    expect(
      await journalAt(dbPath()).run("r", async (ctx) =>
        ctx.step("void", () => undefined as unknown as Json, { readOnly: true }),
      ),
    ).toMatchObject({
      status: "completed",
      result: null,
    });
  });

  it("resumes a failed run from its last completed step, and records timings and errors per step", async () => {
    const path = dbPath();
    let fail = true;
    let times = 0;
    const clock = { t: Date.parse("2026-12-02T10:00:00.000Z") };
    const j = new Journal(path, { now: () => new Date((clock.t += 1000)) });
    open.push(j);
    const wf = async (ctx: WorkflowContext) => {
      await ctx.step("one", () => (times++, 1), { readOnly: true });
      return ctx.step(
        "two",
        () => {
          if (fail) throw new Error("ERP returned 503");
          return 2;
        },
        { readOnly: true },
      );
    };
    expect(await j.run("r", wf)).toEqual({ status: "failed", runId: "r", step: "two", error: "ERP returned 503" });
    expect(j.getRun("r")).toMatchObject({ status: "failed", reason: "ERP returned 503" });
    expect(j.steps("r")).toEqual([
      expect.objectContaining({
        name: "one",
        status: "done",
        attempts: 1,
        startedAt: expect.any(String),
        finishedAt: expect.any(String),
      }),
      expect.objectContaining({ name: "two", status: "started", attempts: 1, lastError: "ERP returned 503" }),
    ]);
    fail = false;
    expect(await j.run("r", wf)).toMatchObject({ status: "completed", result: 2, resumed: true });
    expect(times).toBe(1);
    expect(j.steps("r")[1]).toMatchObject({ status: "done", attempts: 2 });
    expect(j.steps("r")[1]?.lastError).toBeUndefined();
    expect(j.listRuns().map((r) => [r.runId, r.status])).toEqual([["r", "completed"]]);
  });

  it("refuses a journal written by a newer schema version", () => {
    const path = dbPath();
    journalAt(path).close();
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    expect(() => new Journal(path)).toThrow(/schema version 99/);
  });
});

describe("journal executor service (ADR-006)", () => {
  it("is the executor service in the kernel, and closes its journal when unloaded", async () => {
    const path = dbPath();
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(journalExecutorPlugin({ path }));
      expect(kernel.services.list()).toEqual([
        expect.objectContaining({
          name: EXECUTOR_SERVICE,
          contractVersion: EXECUTOR_CONTRACT_VERSION,
          pluginId: "journal-executor",
        }),
      ]);
      const executor = getExecutor(kernel.services);
      const outcome = await executor.run("r", async (ctx) => ctx.step("hello", () => "world", { readOnly: true }));
      expect(outcome).toMatchObject({ status: "completed", result: "world" });
      expect(await executor.steps("r")).toEqual([expect.objectContaining({ name: "hello", status: "done" })]);
      await kernel.unloadPlugin("journal-executor");
      expect(kernel.services.has(EXECUTOR_SERVICE)).toBe(false);
      // The file is closed and complete: another journal can read it.
      expect(journalAt(path).getRun("r")).toMatchObject({ status: "completed" });
    } finally {
      await kernel.dispose();
    }
  });
});
