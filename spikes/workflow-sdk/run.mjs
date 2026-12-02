// G-S06 runner: runs the shared fixture workflow on the Workflow SDK's local World in a plain Node process.
// Usage: node run.mjs <workdir>   (exit 0 completed, 3 paused; KILL_AT env injects a crash)
//
// Same contract as spikes/journal/{inhouse,pi}/run.mjs, so spikes/journal/shared/crash-test.mjs drives it
// unchanged. Requires `npx workflow build` first (standalone target -> .well-known/workflow/v1/flow.mjs).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, STEPS, crashHook } from "../journal/shared/fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2];

// Each work directory gets its own World database; recovery of active runs on start is the default.
process.env.WORKFLOW_TARGET_WORLD = "local";
process.env.WORKFLOW_LOCAL_DATA_DIR = join(dir, "workflow-data");
mkdirSync(process.env.WORKFLOW_LOCAL_DATA_DIR, { recursive: true });

// Serve the combined flow handler on a free local port, adapting Node's http to the handler's fetch API.
const flow = await import(join(HERE, ".well-known", "workflow", "v1", "flow.mjs"));
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = new Request(`http://127.0.0.1${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
  });
  const response =
    req.url.startsWith("/.well-known/workflow/v1/flow") && req.method === "POST"
      ? await flow.POST(request)
      : new Response("not found", { status: 404 });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.PORT = String(server.address().port);

// Start the World as framework integrations do (e.g. @workflow/nest): `start()` is what re-enqueues runs a
// crashed process left active and releases its orphaned steps. Without it, a restarted process never resumes.
const { getWorld } = await import("workflow/runtime");
await (await getWorld()).start?.();

const { getRun, start } = await import("workflow/api");

// The workflow ID the SWC transform assigns (`npx workflow transform workflows/flow.mjs`). Referencing it
// directly avoids transforming this runner; a production integration would transform app code instead.
const fixtureFlow = Object.assign(async () => {}, { workflowId: "workflow//./workflows/flow//fixtureFlow" });

const idFile = join(dir, "run-id");
let run;
if (existsSync(idFile)) {
  run = getRun(readFileSync(idFile, "utf8").trim());
} else {
  run = await start(fixtureFlow, [dir]);
  writeFileSync(idFile, run.runId);
}

let code;
try {
  await run.returnValue;
  crashHook()(STEPS.at(-1).name, "after-done"); // the last step's after-done point: completed, not yet exited
  code = EXIT.completed;
} catch (error) {
  const status = await run.status;
  const text = `${error?.message ?? ""} ${error?.cause?.message ?? ""}`;
  if (status === "failed" && text.includes("PAUSED")) code = EXIT.paused;
  else {
    console.error(`unexpected outcome: status=${status} ${text}`);
    code = 1;
  }
}
server.close();
process.exit(code);
