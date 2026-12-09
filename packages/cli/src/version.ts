import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OWN_PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

/** This CLI's version, from its package.json (src/ and dist/ are both one level below it). */
export function cliVersion(packageFile = OWN_PACKAGE): string {
  return (JSON.parse(readFileSync(packageFile, "utf8")) as { version: string }).version;
}
