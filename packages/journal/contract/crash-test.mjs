// SPDX-License-Identifier: Apache-2.0
// The ADR-004 contract suite (Phase 0 subset), for any executor. Moved here from the G-S02 spike
// (spikes/journal/shared/crash-test.mjs) in PH0-T05.
//
// Usage: node contract/crash-test.mjs <path/to/run.mjs> [label] [--allow-conservative-pause] [--results <file.json>]
//
// <run.mjs> runs the fixture workflow (contract/fixture.mjs) on the executor under test:
//   node run.mjs <workdir>   exits 0 when the run completed, 3 when it paused; KILL_AT=<step>:<point> in its
//   environment must make it SIGKILL itself at that fault point. See contract/run-journal.mjs.
//
// For every step x crash point: start the workflow with KILL_AT=<step>:<point> (expect SIGKILL),
// restart it, run it a third time, and check the side effects recorded by the external system:
//   - a step that had completed before the crash never runs again (exactly one effect);
//   - read-only steps may run again only if they were interrupted;
//   - a check-protected step never repeats its effect;
//   - an idempotent step may repeat the call but the target sees one unique key;
//   - an unprotected state-changing step that was interrupted PAUSES the run instead of repeating;
//   - running a finished run again does nothing.
//
// --allow-conservative-pause (ADR-004 §9, for executors that record an attempt before user code runs):
// a run that should have completed may instead pause at the unprotected step, but only if that step and
// every later step never ran, the earlier steps still meet the rules above, and nothing repeated.
// A run that repeats a side effect fails in either mode. The in-house journal is tested strict (the default).

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { STEPS, CRASH_POINTS, EXIT, externalSystem } from "./fixture.mjs";

const args = process.argv.slice(2);
const allowConservativePause = args.includes("--allow-conservative-pause");
const resultsFlag = args.indexOf("--results");
const resultsFile = resultsFlag === -1 ? undefined : resolve(args[resultsFlag + 1]);
const positional = args.filter((a, i) => !a.startsWith("--") && (resultsFlag === -1 || i !== resultsFlag + 1));
if (!positional[0]) {
  console.error("usage: crash-test.mjs <run.mjs> [label] [--allow-conservative-pause] [--results <file.json>]");
  process.exit(2);
}
const runner = resolve(positional[0]);
const label = positional[1] ?? runner;

function start(dir, env = {}) {
  const r = spawnSync(process.execPath, [runner, dir], {
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status, signal: r.signal, stderr: r.stderr };
}

const results = [];
let failures = 0;

function evaluate(caseName, dir, killStep, killPoint, second, third) {
  const ext = externalSystem(dir);
  const count = (s) => ext.entries().filter((e) => e.step === s).length;
  const uniqueKeys = (s) =>
    new Set(
      ext
        .entries()
        .filter((e) => e.step === s)
        .map((e) => e.key),
    ).size;
  const problems = [];
  const killIdx = STEPS.findIndex((s) => s.name === killStep);
  const interruptedUnprotected =
    killStep === "submit-payment" && (killPoint === "after-start" || killPoint === "after-body");

  const payIdx = STEPS.findIndex((s) => s.name === "submit-payment");
  // Conservative pause: expected to complete, paused instead; checked below (payment and later never ran).
  const conservative =
    allowConservativePause && !interruptedUnprotected && second.code === EXIT.paused && third.code === EXIT.paused;
  const expectCode = interruptedUnprotected || conservative ? EXIT.paused : EXIT.completed;
  if (second.code !== expectCode)
    problems.push(
      `restart exit ${second.code} (signal ${second.signal}), expected ${expectCode}: ${second.stderr.slice(0, 300)}`,
    );
  if (third.code !== expectCode) problems.push(`third run exit ${third.code}, expected ${expectCode}`);

  STEPS.forEach((s, i) => {
    const doneBeforeCrash = i < killIdx || (i === killIdx && killPoint === "after-done");
    const interrupted = i === killIdx && (killPoint === "after-start" || killPoint === "after-body");
    const c = count(s.name);
    if (conservative && i >= payIdx) {
      if (c !== 0) problems.push(`${s.name} ran ${c}x, but a conservative pause is only allowed if it never ran`);
      return;
    }
    if (interruptedUnprotected && i > killIdx) {
      if (c !== 0) problems.push(`${s.name} ran ${c}x after the run should have paused`);
      return;
    }
    if (doneBeforeCrash) {
      if (c !== 1) problems.push(`${s.name} completed before the crash but ran ${c}x`);
      return;
    }
    if (s.name === "submit-payment" && interruptedUnprotected) {
      const expected = killPoint === "after-body" ? 1 : 0;
      if (c !== expected) problems.push(`submit-payment ran ${c}x, expected ${expected} (must pause, never repeat)`);
      return;
    }
    if (s.kind === "write-check" || s.kind === "write-unprotected") {
      if (c !== 1) problems.push(`${s.name} ran ${c}x, expected exactly 1`);
    } else if (s.kind === "write-idempotent") {
      if (uniqueKeys(s.name) !== 1)
        problems.push(`${s.name} reached the target with ${uniqueKeys(s.name)} keys, expected 1`);
      if (!interrupted && c !== 1) problems.push(`${s.name} ran ${c}x without being interrupted`);
    } else {
      if (c < 1) problems.push(`${s.name} never ran`);
      if (!interrupted && c !== 1) problems.push(`${s.name} ran ${c}x without being interrupted`);
    }
  });

  const ok = problems.length === 0;
  if (!ok) failures++;
  const outcome = conservative ? "paused (conservative)" : second.code === EXIT.paused ? "paused" : "completed";
  results.push({ case: caseName, ok, outcome, problems });
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${caseName.padEnd(30)} -> ${outcome.padEnd(21)}${ok ? "" : "  " + problems.join("; ")}`,
  );
}

// Baseline: no crash.
{
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-"));
  const first = start(dir);
  const again = start(dir);
  const ext = externalSystem(dir);
  const once = STEPS.every((s) => ext.entries().filter((e) => e.step === s.name).length === 1);
  const ok = first.code === EXIT.completed && again.code === EXIT.completed && once;
  if (!ok) failures++;
  results.push({ case: "no crash, then run again", ok });
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${"no crash, then run again".padEnd(30)} -> ${first.code === 0 ? "completed" : first.code}${ok ? "" : "  " + first.stderr.slice(0, 300)}`,
  );
  rmSync(dir, { recursive: true, force: true });
}

for (const step of STEPS) {
  for (const point of CRASH_POINTS) {
    const dir = mkdtempSync(join(tmpdir(), "tw-journal-"));
    const caseName = `${step.name}:${point}`;
    const first = start(dir, { KILL_AT: caseName });
    if (first.signal !== "SIGKILL") {
      failures++;
      results.push({
        case: caseName,
        ok: false,
        problems: [`crash point never reached (exit ${first.code}): ${first.stderr.slice(0, 200)}`],
      });
      console.log(`FAIL  ${caseName.padEnd(30)} -> crash point never reached ${first.stderr.slice(0, 200)}`);
      rmSync(dir, { recursive: true, force: true });
      continue;
    }
    const second = start(dir);
    const third = start(dir);
    evaluate(caseName, dir, step.name, point, second, third);
    rmSync(dir, { recursive: true, force: true });
  }
}

const summary = {
  label,
  mode: allowConservativePause ? "allow-conservative-pause" : "strict",
  passed: results.filter((r) => r.ok).length,
  failed: failures,
  cases: results,
};
if (resultsFile) writeFileSync(resultsFile, JSON.stringify(summary, null, 2) + "\n");
console.log(`\n${label}: ${summary.passed} passed, ${summary.failed} failed${resultsFile ? ` -> ${resultsFile}` : ""}`);
process.exit(failures ? 1 : 0);
