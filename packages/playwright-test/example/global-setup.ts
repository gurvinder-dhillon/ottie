// Starts the repository's local web fixture for the sample tests, and stops it afterwards.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export default async function globalSetup(): Promise<() => Promise<void>> {
  const href = pathToFileURL(resolve(import.meta.dirname, "../../../fixtures/web/server.mjs")).href;
  const { startWebFixtureServer } = (await import(href)) as {
    startWebFixtureServer(): Promise<{ url: string; close(): Promise<void> }>;
  };
  const server = await startWebFixtureServer();
  process.env["PORTAL_URL"] = server.url;
  return () => server.close();
}
