// Broken executor for --allow-conservative-pause: on restart it runs every remaining step (the payment included)
// and then reports "paused". A conservative pause is only allowed if the payment never ran, so the suite must fail.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.argv[2];
const restart = existsSync(join(dir, "journal.db"));
const real = join(dirname(fileURLToPath(import.meta.url)), "../../contract/run-journal.mjs");
const r = spawnSync(process.execPath, [real, dir], { stdio: "inherit" });
if (r.signal) process.kill(process.pid, r.signal);
process.exit(restart && !process.env.KILL_AT ? 3 : (r.status ?? 1));
