// SPDX-License-Identifier: Apache-2.0
// The contract suite's runner for the Python function-style fixture (#232): it runs steps_contract_flow.py with the
// Python in OTTIE_PYTHON and mirrors how it ended, so a SIGKILL of the flow reads as a SIGKILL of this runner.
//   OTTIE_PYTHON=<python> OTTIE_KERNEL=<bin.js> node packages/journal/contract/crash-test.mjs <this file> python-steps
/* global process */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const flow = fileURLToPath(new URL("./steps_contract_flow.py", import.meta.url));
const r = spawnSync(process.env.OTTIE_PYTHON ?? "python3", [flow, process.argv[2]], { stdio: "inherit" });
if (r.signal) process.kill(process.pid, r.signal);
else process.exit(r.status ?? 1);
