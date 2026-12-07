import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The ADR-004 contract suite (contract/crash-test.mjs): SIGKILL at 4 points in each of 5 steps, restart, run again.
// The journal must pass strict; executors that repeat side effects must fail, in either mode.
// The suite runs for about a minute, so it must not block the Vitest worker: a worker whose event loop is blocked
// cannot read the main process's replies, and Vitest fails the run with `Timeout calling "onTaskUpdate"` (#208).

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const suite = join(root, "contract", "crash-test.mjs");

interface Summary {
  mode: string;
  passed: number;
  failed: number;
  cases: Array<{ case: string; ok: boolean; problems?: string[] }>;
}

async function runSuite(runner: string, ...flags: string[]): Promise<{ code: number | null; summary: Summary }> {
  const dir = mkdtempSync(join(tmpdir(), "tw-contract-"));
  try {
    const results = join(dir, "results.json");
    const child = spawn(process.execPath, [suite, join(root, runner), "under-test", ...flags, "--results", results], {
      stdio: "ignore",
      timeout: 120_000,
    });
    const [code] = (await once(child, "close")) as [number | null];
    return { code, summary: JSON.parse(readFileSync(results, "utf8")) as Summary };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const failing = (s: Summary) => s.cases.filter((c) => !c.ok).map((c) => c.case);

describe("ADR-004 contract suite", () => {
  it("the journal passes all 21 cases in strict mode", async () => {
    let eventLoopTurned = false;
    setImmediate(() => (eventLoopTurned = true));
    const { code, summary } = await runSuite("contract/run-journal.mjs");
    expect(eventLoopTurned, "the suite blocked the Vitest worker (#208)").toBe(true);
    expect(failing(summary)).toEqual([]);
    expect(summary).toMatchObject({ mode: "strict", passed: 21, failed: 0 });
    expect(code).toBe(0);
  }, 120_000);

  it("fails an executor that journals nothing (every restart repeats every effect)", async () => {
    const { code, summary } = await runSuite("test-fixtures/contract/no-journal.mjs");
    expect(code).toBe(1);
    expect(summary.failed).toBe(21);
    expect(summary.cases.find((c) => c.case === "read-status:after-done")?.problems?.join()).toMatch(
      /completed before the crash but ran 3x/,
    );
  }, 120_000);

  it("fails a workflow whose payment step is wrongly declared read-only (it repeats instead of pausing)", async () => {
    const { code, summary } = await runSuite("test-fixtures/contract/misdeclared-read-only.mjs");
    expect(code).toBe(1);
    expect(failing(summary)).toEqual(["submit-payment:after-start", "submit-payment:after-body"]);
  }, 120_000);

  it("with --allow-conservative-pause, still fails an executor that pauses after the payment ran", async () => {
    const { code, summary } = await runSuite(
      "test-fixtures/contract/pause-after-effect.mjs",
      "--allow-conservative-pause",
    );
    expect(code).toBe(1);
    expect(summary.mode).toBe("allow-conservative-pause");
    expect(summary.cases.find((c) => c.case === "read-config:before-start")?.problems?.join()).toMatch(
      /submit-payment ran 1x, but a conservative pause is only allowed if it never ran/,
    );
  }, 120_000);
});
