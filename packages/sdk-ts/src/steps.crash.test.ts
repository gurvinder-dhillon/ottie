import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #228: the ADR-004 contract suite, strict, on the contract fixture written with function-style steps. Every step x
// every crash point: SIGKILL, restart, run again, and check the external system's side effects.

const here = fileURLToPath(new URL(".", import.meta.url));
const crashTest = resolve(here, "../../journal/contract/crash-test.mjs");
const runner = resolve(here, "../contract/steps-runner.mjs");

describe("function-style steps pass the ADR-004 crash test (#228)", () => {
  it("never repeats a completed step, probes check, reuses keys and pauses an interrupted unprotected step", () => {
    const r = spawnSync(process.execPath, [crashTest, runner, "sdk-steps"], { encoding: "utf8", timeout: 600_000 });
    const lines = r.stdout.split("\n").filter((l) => /^(PASS|FAIL) /.test(l));
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(lines.filter((l) => l.startsWith("FAIL"))).toEqual([]);
    expect(lines).toHaveLength(21); // the no-crash baseline and 5 steps x 4 crash points
  }, 600_000);
});
