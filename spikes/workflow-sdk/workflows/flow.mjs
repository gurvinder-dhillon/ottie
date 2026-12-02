// G-S06: the shared G-S02 fixture workflow on the Vercel Workflow SDK.
//
// Each fixture step is a "use step" function; the workflow is a "use workflow" function. The ADR-004
// layer sits inside each step: on a re-run (attempt > 1) a read-only step runs again, a check-protected
// step probes first, an idempotent step re-runs with a stable key, and an unprotected state-changing
// step pauses (FatalError) instead of repeating.
//
// Crash points match the in-house journal's as closely as this runtime allows:
//   before-start / after-done(previous step)  -> at entry of the step function
//   after-start                               -> after the ADR-004 checks, before the side effect
//   after-body                                -> after the side effect, before the step returns
// The SDK records a step as started before user code runs, so "before-start" is already an attempt.

import { FatalError, getStepMetadata } from "workflow";
import { STEPS, bodies, crashHook, externalSystem } from "../../journal/shared/fixture.mjs";

const PAUSED = "PAUSED";

async function runStep(index, dir) {
  const step = STEPS[index];
  const crash = crashHook();
  if (index > 0) crash(STEPS[index - 1].name, "after-done");
  crash(step.name, "before-start");

  const ext = externalSystem(dir);
  const { attempt, stepId } = getStepMetadata();
  if (attempt > 1) {
    if (step.kind === "write-check") {
      if (ext.has(step.name)) return { invoice: "INV-1", posted: true }; // check probe: already done
    } else if (step.kind === "write-unprotected") {
      throw new FatalError(
        `${PAUSED} at ${step.name}: re-run (attempt ${attempt}) of an unprotected state-changing step`,
      );
    }
    // read-only and idempotent steps simply run again
  }

  crash(step.name, "after-start");
  const result = await bodies(ext)[step.name]({ idempotencyKey: "notify-INV-1", stepId });
  crash(step.name, "after-body");
  return result ?? null;
}

export async function readConfig(dir) {
  "use step";
  return runStep(0, dir);
}

export async function postInvoice(dir) {
  "use step";
  return runStep(1, dir);
}

export async function notifyApi(dir) {
  "use step";
  return runStep(2, dir);
}

export async function submitPayment(dir) {
  "use step";
  return runStep(3, dir);
}

export async function readStatus(dir) {
  "use step";
  return runStep(4, dir);
}

export async function fixtureFlow(dir) {
  "use workflow";
  return {
    "read-config": await readConfig(dir),
    "post-invoice": await postInvoice(dir),
    "notify-api": await notifyApi(dir),
    "submit-payment": await submitPayment(dir),
    "read-status": await readStatus(dir),
  };
}
