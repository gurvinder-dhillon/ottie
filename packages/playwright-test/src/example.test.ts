import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// PH1-T33: runs the sample Playwright Test project in example/ with the real runner, and checks its JSON report:
// plain Playwright and a Taskwright flow pass together, and a retried test resumes its run (it is "flaky": the first
// attempt fails on purpose after submitting, the retry passes because the submit step is replayed, not repeated).

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface Spec {
  title: string;
  tests: Array<{ status: string; results: Array<{ status: string; retry: number }> }>;
}

function specs(suite: { specs?: Spec[]; suites?: unknown[] }): Spec[] {
  return [...(suite.specs ?? []), ...((suite.suites ?? []) as Array<typeof suite>).flatMap(specs)];
}

describe("@taskwright/playwright-test in a real Playwright Test run", () => {
  it("runs Taskwright flows from Playwright tests, and a retry resumes the run", () => {
    const out = mkdtempSync(join(tmpdir(), "tw-pwt-"));
    try {
      const run = spawnSync(
        process.execPath,
        [join(root, "node_modules/@playwright/test/cli.js"), "test", "-c", "example", "--reporter=json"],
        { cwd: root, encoding: "utf8", env: { ...process.env, PWT_OUTPUT_DIR: out }, timeout: 180_000 },
      );
      expect(run.status, run.stderr).toBe(0); // a flaky test does not fail the run
      const report = JSON.parse(run.stdout) as { suites: Array<{ specs?: Spec[]; suites?: unknown[] }> };
      const all = report.suites.flatMap(specs);
      const byTitle = Object.fromEntries(all.map((s) => [s.title, s.tests[0]]));
      expect(byTitle["plain Playwright and a durable Taskwright flow in one test"]).toMatchObject({
        status: "expected",
      });
      const retried = byTitle["a Playwright retry resumes the run instead of repeating it"];
      expect(retried?.status).toBe("flaky");
      expect(retried?.results.map((r) => [r.retry, r.status])).toEqual([
        [0, "failed"],
        [1, "passed"],
      ]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 200_000);
});
