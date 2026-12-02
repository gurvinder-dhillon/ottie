// Broken executor: journals nothing, so every restart repeats every side effect. The contract suite must fail it.
import { STEPS, EXIT, externalSystem, crashHook, bodies } from "../../contract/fixture.mjs";

const dir = process.argv[2];
const ext = externalSystem(dir);
const body = bodies(ext);
const fault = crashHook();
for (const s of STEPS) {
  fault(s.name, "before-start");
  fault(s.name, "after-start");
  await body[s.name]({ idempotencyKey: `key-${s.name}` });
  fault(s.name, "after-body");
  fault(s.name, "after-done");
}
process.exit(EXIT.completed);
