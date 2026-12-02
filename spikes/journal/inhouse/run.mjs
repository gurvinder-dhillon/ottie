// Runs the shared fixture workflow on the in-house journal.
// Usage: node run.mjs <workdir>   (exit 0 completed, 3 paused; KILL_AT env injects a crash)
import { join } from "node:path";
import { Journal } from "./journal.mjs";
import { STEPS, EXIT, externalSystem, crashHook, bodies } from "../shared/fixture.mjs";

const dir = process.argv[2];
const ext = externalSystem(dir);
const body = bodies(ext);
const journal = new Journal(join(dir, "journal.db"), { crashPoint: crashHook() });

const optsFor = (kind) =>
  ({
    "read-python": { readOnly: true },
    read: { readOnly: true },
    "write-check": { check: () => (ext.has("post-invoice") ? { invoice: "INV-1", posted: true } : undefined) },
    "write-idempotent": { idempotencyKey: "notify-INV-1" },
    "write-unprotected": {},
  })[kind];

const outcome = await journal.run("run-1", async (ctx) => {
  const results = {};
  for (const s of STEPS) results[s.name] = await ctx.step(s.name, body[s.name], optsFor(s.kind));
  return results;
});
process.exit(outcome.status === "completed" ? EXIT.completed : EXIT.paused);
