// SPDX-License-Identifier: Apache-2.0
// Runs the contract fixture on @taskwright/journal (build it first). Usage: node run-journal.mjs <workdir>
// Exit 0: completed, 3: paused. KILL_AT=<step>:<point> makes the journal's fault hook SIGKILL this process.
import { join } from "node:path";
import { Journal } from "../dist/index.js";
import { STEPS, EXIT, externalSystem, crashHook, bodies } from "./fixture.mjs";

const dir = process.argv[2];
const ext = externalSystem(dir);
const body = bodies(ext);
const journal = new Journal(join(dir, "journal.db"), { faultInjection: crashHook() });

const optionsFor = (kind) =>
  ({
    "read-python": { readOnly: true },
    read: { readOnly: true },
    "write-check": { check: () => (ext.has("post-invoice") ? { invoice: "INV-1", posted: true } : undefined) },
    "write-idempotent": { idempotencyKey: "notify-INV-1" },
    "write-unprotected": {},
  })[kind];

const outcome = await journal.run("run-1", async (ctx) => {
  const results = {};
  for (const s of STEPS) results[s.name] = await ctx.step(s.name, body[s.name], optionsFor(s.kind));
  return results;
});
journal.close();
if (outcome.status === "failed") {
  console.error(`run failed: ${outcome.error}`);
  process.exit(1);
}
process.exit(outcome.status === "completed" ? EXIT.completed : EXIT.paused);
