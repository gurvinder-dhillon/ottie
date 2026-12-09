// SPDX-License-Identifier: Apache-2.0
// The ADR-004 contract fixture (packages/journal/contract/fixture.mjs) written with function-style steps (#228), run
// through createRuntime on the journal executor. Build the SDK first, then:
//   node ../journal/contract/crash-test.mjs contract/steps-runner.mjs sdk-steps
// Usage: node steps-runner.mjs <workdir>. Exit 0: completed, 3: paused, 1: failed.
// KILL_AT=<step>:<point> makes the journal's fault hook SIGKILL this process.
/* global console, process */
import { join } from "node:path";
import { OttieKernel } from "@ottie-ai/core";
import { bodies, crashHook, EXIT, externalSystem } from "../../journal/contract/fixture.mjs";
import { createRuntime, journalExecutorPlugin, step, stepContext, workflow } from "../dist/index.js";

const dir = process.argv[2];
const ext = externalSystem(dir);
const body = bodies(ext);

// One named step per fixture step, each with the protection ADR-004 gives its kind.
const readConfig = step("read-config", () => body["read-config"](), { readOnly: true });
const postInvoice = step("post-invoice", (invoice) => body["post-invoice"](invoice), {
  check: (invoice) => (ext.has("post-invoice") ? { invoice, posted: true } : undefined),
});
const notifyApi = step("notify-api", () => body["notify-api"](stepContext()), {
  idempotencyKey: (invoice) => `notify-${invoice}`,
});
const submitPayment = step("submit-payment", () => body["submit-payment"]());
const readStatus = step("read-status", () => body["read-status"](), { readOnly: true });

const fixtureFlow = workflow("contract.fixture", async (invoice) => ({
  "read-config": await readConfig(),
  "post-invoice": await postInvoice(invoice),
  "notify-api": await notifyApi(invoice),
  "submit-payment": await submitPayment(),
  "read-status": await readStatus(),
}));

const kernel = new OttieKernel();
await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db"), faultInjection: crashHook() }));
try {
  const outcome = await createRuntime({ kernel }).run(fixtureFlow, "INV-1", { runId: "run-1" });
  if (outcome.status === "failed") {
    console.error(`run failed: ${outcome.error}`);
    process.exitCode = 1;
  } else {
    process.exitCode = outcome.status === "completed" ? EXIT.completed : EXIT.paused;
  }
} finally {
  await kernel.dispose();
}
