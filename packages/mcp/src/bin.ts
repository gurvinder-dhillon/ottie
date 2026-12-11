#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createLocalKernel, loadProjectConfig, resolveJournalPath } from "ottie";
import { createAuthoringMcpServer, serveAuthoringMcp } from "./server.js";

const parsed = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: false,
  options: {
    "allow-origin": { type: "string", multiple: true },
    "allow-app": { type: "string", multiple: true },
    db: { type: "string" },
    cwd: { type: "string" },
  },
});

const cwd = parsed.values.cwd ?? process.cwd();
const dbPath = resolveJournalPath(cwd, parsed.values.db);
// The allow-list: the server's flags, plus the project's `authoring` list (the one `ottie snapshot` uses, #225).
const authoring = loadProjectConfig(cwd).authoring;
const kernel = await createLocalKernel(dbPath, cwd); // plugins come from <cwd>/ottie.config.json

try {
  const server = createAuthoringMcpServer({
    kernel,
    cwd,
    dbPath,
    allowedOrigins: [...(parsed.values["allow-origin"] ?? []), ...(authoring?.allowOrigins ?? [])],
    allowedApps: [...(parsed.values["allow-app"] ?? []), ...(authoring?.allowApps ?? [])],
  });
  await serveAuthoringMcp(server, process.stdin, process.stdout);
} finally {
  await kernel.dispose();
}
