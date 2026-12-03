import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// PH1-T37 crash test, in the style of the ADR-004 contract suite: SIGKILL the process at every fault point of every
// step of a parent flow and its child run, restart it, and check the external system saw each effect exactly once.

const runner = resolve(fileURLToPath(new URL(".", import.meta.url)), "../contract/callflow-runner.mjs");
const STEPS = ["prepare", "pay", "reserve", "charge", "file-receipt", "notify"];
const POINTS = ["before-start", "after-start", "after-body", "after-done"];

function start(dir: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [runner, dir], {
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status, signal: r.signal, stdout: r.stdout.trim(), stderr: r.stderr };
}

function effects(dir: string): Array<{ step: string; key?: string }> {
  const file = join(dir, "effects.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { step: string; key?: string });
}

describe("ctx.callFlow survives SIGKILL at every step and fault point (PH1-T37)", () => {
  const cases = STEPS.flatMap((step) => POINTS.map((point) => ({ step, point })));

  it.each(cases)(
    "kill at $step:$point",
    ({ step, point }) => {
      const dir = mkdtempSync(join(tmpdir(), "tw-callflow-crash-"));
      try {
        const first = start(dir, { KILL_AT: `${step}:${point}` });
        expect(first.signal, first.stderr).toBe("SIGKILL");

        let second = start(dir);
        if (second.code === 3) {
          // Only the unprotected child step may pause, and only if it was interrupted mid-body.
          expect(step).toBe("file-receipt");
          expect(["after-start", "after-body"]).toContain(point);
          const paused = JSON.parse(second.stdout) as { run: string; step: string };
          expect(paused).toEqual({ run: "parent/pay", step: "file-receipt" });
          // A person checks the external system and resolves the CHILD; the parent is released with it.
          const happened = effects(dir).some((e) => e.step === "file-receipt");
          const resolution = happened ? { ...paused, result: true } : { ...paused, rerun: true };
          second = start(dir, { RESOLVE: JSON.stringify(resolution) });
        }
        expect(second.code, second.stderr).toBe(0);
        expect(JSON.parse(second.stdout)).toEqual({ result: "rcpt-INV-1" });

        const third = start(dir); // a finished run does nothing
        expect(third.code, third.stderr).toBe(0);

        const log = effects(dir);
        const count = (s: string) => log.filter((e) => e.step === s).length;
        const keys = (s: string) => new Set(log.filter((e) => e.step === s).map((e) => e.key));
        expect(count("charge")).toBe(1); // check-protected: never repeated
        expect(count("file-receipt")).toBe(1); // unprotected: paused instead of repeating
        expect(keys("reserve")).toEqual(new Set(["reserve-INV-1"])); // idempotent: one key
        expect(keys("notify")).toEqual(new Set(["notify-INV-1"]));
        // A read-only step repeats its effect only when it was killed after its body ran but before it was journaled.
        expect(count("prepare")).toBe(step === "prepare" && point === "after-body" ? 2 : 1);
        // The child's effects never run before the parent reached the call, so nothing leaks across runs.
        expect(log.findIndex((e) => e.step === "reserve")).toBeGreaterThan(log.findIndex((e) => e.step === "prepare"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
