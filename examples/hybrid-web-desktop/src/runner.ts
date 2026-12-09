// SPDX-License-Identifier: Apache-2.0
// Runs the exit flow in its own process, so the exit test can SIGKILL it mid-run and start it again.
// Usage: node dist/runner.js <journal.db> <run-id> <input-json>   (secret in OTTIE_EXIT_SECRET)
// OTTIE_EXIT_FLOW=flow-steps runs the function-style copy of the flow (flow-steps.ts, #228) instead of flow.ts.
// Prints the run outcome as JSON. Exit 0: completed, 2: paused, 1: failed.

import { createRuntime } from "@ottie-ai/sdk";
import type { hybridInvoice as Flow } from "./flow.js";
import { createExitKernel } from "./kernel.js";

const flowModule = process.env["OTTIE_EXIT_FLOW"] === "flow-steps" ? "./flow-steps.js" : "./flow.js";
const { hybridInvoice } = (await import(flowModule)) as { hybridInvoice: typeof Flow };
const [journal, runId, rawInput] = process.argv.slice(2);
if (!journal || !runId || !rawInput) throw new Error("usage: runner.js <journal.db> <run-id> <input-json>");
const input = JSON.parse(rawInput) as { desktop?: boolean };
const { kernel } = await createExitKernel({
  journal,
  secret: process.env["OTTIE_EXIT_SECRET"] ?? "",
  desktop: input.desktop ?? true,
});
try {
  const outcome = await createRuntime({ kernel, project: "phase0-exit", environment: "test" }).run(
    hybridInvoice,
    input as never,
    { runId, trigger: { kind: "test" } },
  );
  process.stdout.write(JSON.stringify(outcome) + "\n");
  process.exitCode = outcome.status === "completed" ? 0 : outcome.status === "paused" ? 2 : 1;
} finally {
  await kernel.dispose();
}
