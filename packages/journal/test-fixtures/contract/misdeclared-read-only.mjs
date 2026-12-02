// Broken workflow: the unprotected payment is declared readOnly, so after a crash mid-step it runs again
// instead of pausing. Uses the real journal; the contract suite must fail it on the payment cases.
import { join } from "node:path";
import { Journal } from "../../dist/index.js";
import { STEPS, EXIT, externalSystem, crashHook, bodies } from "../../contract/fixture.mjs";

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
    "write-unprotected": { readOnly: true }, // the bug
  })[kind];
const outcome = await journal.run("run-1", async (ctx) => {
  for (const s of STEPS) await ctx.step(s.name, body[s.name], optionsFor(s.kind));
  return null;
});
journal.close();
process.exit(outcome.status === "completed" ? EXIT.completed : EXIT.paused);
