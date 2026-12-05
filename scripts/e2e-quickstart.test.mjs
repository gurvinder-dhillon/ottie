// SPDX-License-Identifier: Apache-2.0
// The Quickstart page and what `ottie init` generates cannot drift apart (PH1-T20):
//   node --test scripts/e2e-quickstart.test.mjs     (after `pnpm build`)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { QUICKSTART_COMMANDS } from "./e2e-quickstart.mjs";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const page = readFileSync(join(ROOT, "docs", "getting-started", "quickstart.md"), "utf8");

/** Code without comments and blank lines, so prose comments may differ but code may not. */
const code = (src) =>
  src
    .split("\n")
    .map((l) => l.replace(/\s+\/\/.*$/, "").trimEnd())
    .filter((l) => l.trim() && !l.trim().startsWith("//"))
    .join("\n");

test("the Quickstart page shows every command the CI job runs, in that order", () => {
  let from = 0;
  for (const cmd of QUICKSTART_COMMANDS) {
    const at = page.indexOf(cmd, from);
    assert.ok(at >= 0, `the Quickstart page does not show "${cmd}" (after the previous command)`);
    from = at;
  }
});

test("the flow on the Quickstart page is the one ottie init generates", () => {
  const dir = mkdtempSync(join(tmpdir(), "tw-quickstart-page-"));
  try {
    execFileSync(process.execPath, [join(ROOT, "packages", "cli", "dist", "bin.js"), "init", "p"], { cwd: dir });
    const generated = readFileSync(join(dir, "p", "flows", "submit-invoice.ts"), "utf8");
    const shown = /```ts\n([\s\S]*?)```/.exec(page)?.[1] ?? "";
    // The page leaves out the flow's description line; everything else is the same code.
    const generatedCode = code(generated)
      .split("\n")
      .filter((l) => !l.trim().startsWith("description:"))
      .join("\n");
    assert.equal(code(shown), generatedCode);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
