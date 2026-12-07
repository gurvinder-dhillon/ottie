import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Journal, LeaseLostError, RunLeasedError } from "./index.js";

// PH0-T22: several processes share one journal, and only one worker ever owns a run.

const worker = resolve(dirname(fileURLToPath(import.meta.url)), "../test-fixtures/concurrency/worker.mjs");
const dirs: string[] = [];
const journals: Journal[] = [];
afterEach(() => {
  while (journals.length) journals.pop()?.close();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function workdir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-concurrency-"));
  dirs.push(dir);
  return dir;
}

function runWorker(db: string, runId: string, effects: string, env: Record<string, string> = {}, delayMs = 5) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    const child = spawn(process.execPath, [worker, db, runId, effects, String(delayMs)], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.on("exit", (code, signal) => done({ code, signal }));
  });
}

function effects(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : [];
}

function open(path: string, options: ConstructorParameters<typeof Journal>[1] = {}): Journal {
  const journal = new Journal(path, options);
  journals.push(journal);
  return journal;
}

describe("journal shared by several processes", () => {
  it("lets 6 processes run 6 different runs on one new journal file at the same time", async () => {
    const dir = workdir();
    const db = join(dir, "journal.db");
    const log = join(dir, "effects.log");
    const runs = ["a", "b", "c", "d", "e", "f"].map((r) => `run-${r}`);
    const exits = await Promise.all(runs.map((run) => runWorker(db, run, log)));
    expect(exits).toEqual(runs.map(() => ({ code: 0, signal: null })));
    for (const run of runs) expect(effects(log).filter((e) => e.startsWith(`${run} pay `))).toHaveLength(1);
  }, 60_000);

  it("lets exactly one of 4 racing processes run a run: every step and the payment happen once", async () => {
    const dir = workdir();
    const db = join(dir, "journal.db");
    const log = join(dir, "effects.log");
    const exits = await Promise.all([1, 2, 3, 4].map(() => runWorker(db, "run-x", log, {}, 20)));
    // Each loser either saw the run leased (4) or, if it started after the winner finished, the completed run (0).
    for (const exit of exits) expect([0, 4]).toContain(exit.code);
    expect(exits.filter((e) => e.code === 4).length).toBeGreaterThan(0);
    const lines = effects(log);
    for (const step of [...Array(8).keys()].map((i) => `read-${i}`).concat("pay")) {
      expect(lines.filter((l) => l.split(" ")[1] === step)).toHaveLength(1);
    }
    expect(new Set(lines.map((l) => l.split(" ")[2])).size).toBe(1); // one worker did all the work
  }, 60_000);

  it("takes over a crashed owner's run at once on the same machine", async () => {
    const dir = workdir();
    const db = join(dir, "journal.db");
    const log = join(dir, "effects.log");
    expect(await runWorker(db, "run-c", log, { KILL_AT: "read-3:after-body" })).toEqual({
      code: null,
      signal: "SIGKILL",
    });
    const started = Date.now();
    expect(await runWorker(db, "run-c", log)).toEqual({ code: 0, signal: null });
    expect(Date.now() - started).toBeLessThan(10_000); // not the 30 s lease
    expect(effects(log).filter((l) => l.includes(" pay "))).toHaveLength(1);
  }, 60_000);
});

describe("run lease", () => {
  it("is taken over from another machine only after it expires, and the old owner then stops writing", () => {
    const path = join(workdir(), "journal.db");
    const clock = { t: Date.parse("2026-12-02T10:00:00.000Z") };
    const now = () => new Date(clock.t);
    const a = open(path, { now, leaseMs: 60_000, owner: { host: "machine-a", pid: process.pid } });
    const b = open(path, { now, leaseMs: 60_000, owner: { host: "machine-b", pid: 4242 } });

    a.beginRun("r");
    a.beginStep("r", 0, "post", {});
    const leased = (() => {
      try {
        b.beginRun("r");
      } catch (error) {
        return error;
      }
    })();
    expect(leased).toBeInstanceOf(RunLeasedError);
    expect((leased as RunLeasedError).message).toMatch(/process \d+ on machine-a/);

    clock.t += 60_001; // machine-a stopped renewing (it hung or lost the network)
    expect(b.beginRun("r")).toMatchObject({ status: "running", resumed: true });
    expect(() => a.completeStep("r", "post", 1)).toThrow(LeaseLostError);
    expect(() => a.beginStep("r", 1, "next", {})).toThrow(LeaseLostError);
    a.failRun("r", "machine-a gave up"); // must not overwrite the new owner's run
    expect(b.getRun("r")).toMatchObject({ status: "running" });
  });

  it("is never taken from a live owner on the same machine, even when its renewal is late", () => {
    const path = join(workdir(), "journal.db");
    const clock = { t: Date.parse("2026-12-02T10:00:00.000Z") };
    const now = () => new Date(clock.t);
    const a = open(path, { now, leaseMs: 1_000, owner: { host: "same", pid: process.pid } });
    const b = open(path, { now, leaseMs: 1_000, owner: { host: "same", pid: 4243 } });
    a.beginRun("r");
    clock.t += 10_000;
    expect(() => b.beginRun("r")).toThrow(RunLeasedError);
  });

  it("is renewed by a heartbeat while the owner runs, and released when the run ends", async () => {
    const path = join(workdir(), "journal.db");
    const a = open(path, { leaseMs: 600, owner: { host: "machine-a", pid: process.pid } });
    const b = open(path, { leaseMs: 600, owner: { host: "machine-b", pid: 4244 } });
    const running = a.run("r", async (ctx) =>
      ctx.step("slow", () => new Promise<number>((done) => setTimeout(() => done(1), 1500)), { readOnly: true }),
    );
    await new Promise((done) => setTimeout(done, 1100)); // well over the lease: only the heartbeat keeps it alive. The lease outlasts the stalls of a busy CI worker
    expect(() => b.beginRun("r")).toThrow(RunLeasedError);
    expect(await running).toMatchObject({ status: "completed" });
    expect(b.beginRun("r")).toMatchObject({ status: "completed" }); // released: anyone can read it
  });

  it("upgrades a version 2 journal (no lease or identity columns) in place", () => {
    const path = join(workdir(), "journal.db");
    const raw = new DatabaseSync(path);
    raw.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, reason TEXT, paused_step TEXT, result TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO runs VALUES ('old', 'failed', 'boom', NULL, NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
      PRAGMA user_version = 2;
    `);
    raw.close();
    const journal = open(path);
    expect(journal.beginRun("old")).toMatchObject({ status: "running", resumed: true });
    const check = new DatabaseSync(path);
    const columns = (check.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((c) => c.name);
    const version = (check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    check.close();
    expect(columns).toEqual(expect.arrayContaining(["owner_id", "owner_host", "owner_pid", "lease_until"]));
    expect(version).toBe(4);
  });
});
