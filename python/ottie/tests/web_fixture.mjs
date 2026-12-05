// Starts the repository's web fixture for the Python SDK's tests: prints {"url"} on the first line, then answers
// each "submissions" line on stdin with the submissions so far, as one JSON line. Exits when stdin closes.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const { startWebFixtureServer } = await import(pathToFileURL(resolve(process.argv[2], "fixtures/web/server.mjs")).href);
const fixture = await startWebFixtureServer();
process.stdout.write(JSON.stringify({ url: fixture.url }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "submissions") process.stdout.write(JSON.stringify(fixture.submissions) + "\n");
}
await fixture.close();
