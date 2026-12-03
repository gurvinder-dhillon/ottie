// SPDX-License-Identifier: Apache-2.0
// Crash-test runner for ctx.callFlow (PH1-T37), in the style of the ADR-004 contract suite. Build the SDK first.
//   node callflow-runner.mjs <workdir>
// Exit 0: completed, 3: paused (prints {"run","step"} on stdout), 1: failed.
// KILL_AT=<step>:<point> makes the process SIGKILL itself at that journal fault point.
// RESOLVE='{"run":…,"step":…,"result"?:…,"rerun"?:true}' resolves a pause first (cascading to waiting parents).
/* global console, process */
import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TaskwrightKernel } from "@taskwright/core";
import { createRuntime, journalExecutorPlugin, workflow, z } from "../dist/index.js";

const dir = process.argv[2];
const effects = join(dir, "effects.log");

/** The external system: one fsync'd line per side effect. */
function record(step, extra = {}) {
  const fd = openSync(effects, "a");
  appendFileSync(fd, JSON.stringify({ step, ...extra }) + "\n");
  fsyncSync(fd);
  closeSync(fd);
}
const has = (step) =>
  existsSync(effects) &&
  readFileSync(effects, "utf8")
    .split("\n")
    .some((l) => l && JSON.parse(l).step === step);

const [killStep, killPoint] = (process.env.KILL_AT ?? ":").split(":");
const faultInjection = (step, point) => {
  if (step === killStep && point === killPoint) process.kill(process.pid, "SIGKILL");
};

// The child: reserve (idempotent), charge (check-protected), file-receipt (unprotected: pauses if interrupted).
const pay = workflow({
  id: "finance.pay",
  input: z.object({ invoice: z.string() }),
  async run(ctx, input) {
    await ctx.step("reserve", ({ idempotencyKey }) => (record("reserve", { key: idempotencyKey }), true), {
      idempotencyKey: `reserve-${input.invoice}`,
    });
    const receipt = await ctx.step("charge", () => (record("charge"), `rcpt-${input.invoice}`), {
      check: () => (has("charge") ? `rcpt-${input.invoice}` : undefined),
    });
    await ctx.step("file-receipt", () => (record("file-receipt"), true));
    return receipt;
  },
});

// The parent: prepare (read-only), pay (the child run), notify (idempotent).
const invoice = workflow({
  id: "finance.invoice",
  input: z.object({ invoice: z.string() }),
  async run(ctx, input) {
    await ctx.step("prepare", () => (record("prepare"), true), { readOnly: true });
    const receipt = await ctx.callFlow("pay", pay, { invoice: input.invoice });
    await ctx.step("notify", ({ idempotencyKey }) => (record("notify", { key: idempotencyKey }), true), {
      idempotencyKey: `notify-${input.invoice}`,
    });
    return receipt;
  },
});

const kernel = new TaskwrightKernel();
await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db"), faultInjection }));
const runtime = createRuntime({ kernel });
try {
  if (process.env.RESOLVE) {
    const { run, step, result, rerun } = JSON.parse(process.env.RESOLVE);
    await runtime.resolvePause(run, rerun ? { step, rerun: true } : { step, result });
  }
  const outcome = await runtime.run(invoice, { invoice: "INV-1" }, { runId: "parent" });
  if (outcome.status === "paused") {
    const [child] = await runtime.children("parent");
    console.log(JSON.stringify(child?.status === "paused" ? { run: child.runId, step: child.pausedStep } : outcome));
    process.exitCode = 3;
  } else if (outcome.status === "failed") {
    console.error(outcome.error);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ result: outcome.result }));
  }
} finally {
  await kernel.dispose();
}
