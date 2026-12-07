// SPDX-License-Identifier: Apache-2.0
// The Quickstart page and what `ottie init` generates cannot drift apart (PH1-T20):
//   node --test scripts/e2e-quickstart.test.mjs     (after `pnpm build`)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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

// Users run the generated .ts files directly, on Node.js 22.18 or later. Node 22 cannot parse `using` declarations
// (and type stripping does not downlevel them), so a newer Node on a developer machine would not notice.
test("nothing ottie init generates needs syntax newer than Node 22", () => {
  const dir = mkdtempSync(join(tmpdir(), "tw-quickstart-node22-"));
  try {
    execFileSync(process.execPath, [join(ROOT, "packages", "cli", "dist", "bin.js"), "init", "p"], { cwd: dir });
    const files = readdirSync(join(dir, "p"), { recursive: true }).filter((f) => /\.(ts|mjs)$/.test(f));
    assert.ok(files.length >= 4, `expected generated sources, found ${files.join(", ")}`);
    for (const file of files) {
      const source = readFileSync(join(dir, "p", file), "utf8");
      assert.doesNotMatch(source, /^\s*(await\s+)?using\s+\w+\s*=/m, `${file} uses a \`using\` declaration`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
