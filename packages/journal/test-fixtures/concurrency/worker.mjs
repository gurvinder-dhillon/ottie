// A worker process for the PH0-T22 concurrency tests. Usage: node worker.mjs <db> <runId> <effects.log> [stepDelayMs]
// Exit 0: completed, 3: paused, 4: another worker owns the run (RunLeasedError), 1: anything else.
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Journal, RunLeasedError } from "../../dist/index.js";

const [db, runId, effects, delay = "5"] = process.argv.slice(2);
const journal = new Journal(db, {
  faultInjection: (step, point) => {
    if (process.env.KILL_AT === `${step}:${point}`) process.kill(process.pid, "SIGKILL");
  },
});
const effect = (step) => appendFileSync(effects, `${runId} ${step} ${process.pid}\n`);
try {
  const outcome = await journal.run(runId, async (ctx) => {
    for (let i = 0; i < 8; i++) {
      await ctx.step(
        `read-${i}`,
        async () => {
          effect(`read-${i}`);
          await sleep(Number(delay));
          return i;
        },
        { readOnly: true },
      );
    }
    return ctx.step("pay", () => (effect("pay"), { paid: true }));
  });
  journal.close();
  process.exit(outcome.status === "completed" ? 0 : outcome.status === "paused" ? 3 : 1);
} catch (error) {
  journal.close();
  if (error instanceof RunLeasedError) process.exit(4);
  console.error(error);
  process.exit(1);
}
