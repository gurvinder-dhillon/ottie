#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createLocalKernel, resolveJournalPath } from "@taskwright/cli";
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
const kernel = await createLocalKernel(dbPath, cwd); // plugins come from <cwd>/taskwright.config.json

try {
  const server = createAuthoringMcpServer({
    kernel,
    cwd,
    dbPath,
    allowedOrigins: parsed.values["allow-origin"] ?? [],
    allowedApps: parsed.values["allow-app"] ?? [],
  });
  await serveAuthoringMcp(server, process.stdin, process.stdout);
} finally {
  await kernel.dispose();
}
