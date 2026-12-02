// Runs the shared fixture workflow on Pi Durable (@earendil-works/pi-durable 1.7.0).
// One durable task, one phase per step; the checkpoint carries the results so far.
//   PI_MODE=naive  (default) idiomatic Pi: do the step, then commit the next phase.
//   PI_MODE=adr004 adds an ADR-004 layer: commit a "started" marker before the body, and on
//                  restart handle an interrupted step by check / readOnly / idempotencyKey / pause.
// Usage: node run.mjs <workdir>   (exit 0 completed, 3 paused; KILL_AT env injects a crash)

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { STEPS, EXIT, externalSystem, crashHook, bodies } from "../shared/fixture.mjs";

const context = BACKGROUND_CONTEXT;
const dir = process.argv[2];
const MODE = process.env.PI_MODE ?? "naive";
const ext = externalSystem(dir);
const body = bodies(ext);
const crash = crashHook();

const optsFor = (kind) =>
  ({
    "read-python": { readOnly: true },
    read: { readOnly: true },
    "write-check": { check: () => (ext.has("post-invoice") ? { invoice: "INV-1", posted: true } : undefined) },
    "write-idempotent": { idempotencyKey: "notify-INV-1" },
    "write-unprotected": {},
  })[kind];

const terminal = (outcome) => () => ({ status: "terminal", outcome });

function phaseFor(step, index) {
  const next = STEPS[index + 1]?.name;
  const opts = optsFor(step.kind);
  return async (task, runtime, taskContext) => {
    const cp = task.state.checkpoint;
    const results = cp.results ?? {};
    const advance = (result) => {
      const merged = { ...results, [step.name]: result };
      return next
        ? () => ({ status: "running", checkpoint: { phase: next, results: merged } })
        : terminal({ status: "completed", result: merged });
    };

    if (MODE === "adr004" && cp.started) {
      // This step started in an earlier process and never committed its result.
      if (opts.check) {
        const probed = opts.check();
        if (probed !== undefined) {
          await runtime.commit(advance(probed), taskContext);
          return;
        }
      } else if (!opts.readOnly && !opts.idempotencyKey) {
        await runtime.commit(
          terminal({
            status: "failed",
            error: { message: `PAUSED at ${step.name}: interrupted, no check or idempotencyKey` },
          }),
          taskContext,
        );
        return;
      }
    }

    crash(step.name, "before-start");
    if (MODE === "adr004") {
      await runtime.commit(
        () => ({ status: "running", checkpoint: { phase: step.name, started: true, results } }),
        taskContext,
      );
    }
    crash(step.name, "after-start");
    const result = (await body[step.name]({ idempotencyKey: opts.idempotencyKey })) ?? null;
    crash(step.name, "after-body");
    await runtime.commit(advance(result), taskContext);
    crash(step.name, "after-done");
  };
}

const Flow = defineTask({
  name: "spike.flow",
  version: 1,
  initial: () => ({ phase: STEPS[0].name, results: {} }),
  phases: Object.fromEntries(STEPS.map((s, i) => [s.name, phaseFor(s, i)])),
  abort: (_task, runtime, taskContext) => runtime.commit(terminal({ status: "aborted" }), taskContext),
});

const registry = createRegistry();
registry.install(defineExtension({ name: "spike", tasks: [Flow] }));
const harness = await Harness.open(
  await openNodeSqliteStorage(join(dir, "pi.sqlite")),
  { models: createModels(), registry },
  context,
);
const root = await harness.root(context);

const idFile = join(dir, "task-id");
let id;
if (existsSync(idFile)) {
  id = JSON.parse(readFileSync(idFile, "utf8"));
} else {
  id = await root.commit((tx) => tx.createTask(Flow, {}, { ownership: { kind: "conversation" } }), context);
  writeFileSync(idFile, JSON.stringify(id));
}
harness.resume();
const done = await harness.waitForTask(id, context);
await harness.close(context);
const outcome = done.state.outcome;
if (outcome.status === "completed") process.exit(EXIT.completed);
if (outcome.status === "failed" && String(outcome.error?.message).startsWith("PAUSED")) process.exit(EXIT.paused);
console.error("unexpected outcome", JSON.stringify(outcome));
process.exit(1);
