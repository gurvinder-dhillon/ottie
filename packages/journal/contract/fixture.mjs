// SPDX-License-Identifier: Apache-2.0
// The ADR-004 contract suite fixture (moved from the G-S02 spike in PH0-T05). Engine-independent.
//
// The "external system" is an append-only log file: every side effect a step performs is one
// fsync'd JSON line. The crash test reads it afterwards to count how often each step really ran.
//
// Five steps cover the ADR-004 cases:
//   read-config    read-only, body runs in a *Python* process (result journaled by Node)
//   post-invoice   state-changing, protected by a read-only `check` probe
//   notify-api     state-changing, protected by an idempotency key (the target dedups)
//   submit-payment state-changing, unprotected -> must PAUSE if interrupted, never repeat
//   read-status    read-only

import { appendFileSync, openSync, fsyncSync, closeSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const EXIT = { completed: 0, paused: 3 };

export const STEPS = [
  { name: "read-config", kind: "read-python" },
  { name: "post-invoice", kind: "write-check" },
  { name: "notify-api", kind: "write-idempotent" },
  { name: "submit-payment", kind: "write-unprotected" },
  { name: "read-status", kind: "read" },
];

export const CRASH_POINTS = ["before-start", "after-start", "after-body", "after-done"];

export function externalSystem(dir) {
  const file = join(dir, "effects.log");
  return {
    record(step, extra = {}) {
      const fd = openSync(file, "a");
      appendFileSync(fd, JSON.stringify({ step, pid: process.pid, ...extra }) + "\n");
      fsyncSync(fd);
      closeSync(fd);
    },
    entries() {
      if (!existsSync(file)) return [];
      return readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    },
    has(step) {
      return this.entries().some((e) => e.step === step);
    },
  };
}

// KILL_AT="<step>:<point>" kills this process with SIGKILL at that exact point.
export function crashHook(env = process.env) {
  const target = env.KILL_AT;
  return (step, point) => {
    if (target && target === `${step}:${point}`) process.kill(process.pid, "SIGKILL");
  };
}

const PYTHON_READ_CONFIG = 'import json; print(json.dumps({"currency": "EUR", "source": "python"}))';

// Step bodies, shared by every engine. Each performs its side effect via the external system.
export function bodies(ext) {
  return {
    "read-config": () => {
      // Runs in a separate Python process; its stdout JSON is the step result.
      const out = execFileSync("python3", ["-I", "-c", PYTHON_READ_CONFIG], { encoding: "utf8" });
      ext.record("read-config");
      return JSON.parse(out);
    },
    "post-invoice": () => {
      ext.record("post-invoice");
      return { invoice: "INV-1", posted: true };
    },
    "notify-api": ({ idempotencyKey }) => {
      ext.record("notify-api", { key: idempotencyKey });
      return { notified: true };
    },
    "submit-payment": () => {
      ext.record("submit-payment");
      return { paid: 100 };
    },
    "read-status": () => {
      ext.record("read-status");
      return { status: "ok" };
    },
  };
}
