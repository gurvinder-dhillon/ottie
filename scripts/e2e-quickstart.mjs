#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Runs the Quickstart (docs/getting-started/quickstart.md) the way a user does, so it can never go stale (PH1-T20):
//
//   ottie init my-first-automation  ->  npm install  ->  PORTAL_API_KEY=demo-key npm start  ->  npm test
//   ->  ottie runs  ->  ottie run ... --trace
//
// Run it after `pnpm build`, with Playwright's Chromium installed. Ottie's packages are packed from this checkout and
// installed from those tarballs, so it works before anything is published; everything else comes from npm as it does
// for users. Exit 0 means a new user's first five minutes work.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

/** The commands the Quickstart page shows, in order; a unit test checks the page still contains each of them. */
export const QUICKSTART_COMMANDS = [
  "ottie init my-first-automation",
  "cd my-first-automation",
  "npm install",
  "npx playwright install chromium",
  "PORTAL_API_KEY=demo-key npm start",
  "npm test",
  "ottie runs",
  "PORTAL_API_KEY=demo-key ottie run flows/submit-invoice.ts --input-file inputs/invoice.json --trace",
];

function run(cmd, args, cwd, env = {}) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
}

function expectIn(text, needle, what) {
  if (!text.includes(needle)) throw new Error(`${what}: expected "${needle}" in:\n${text}`);
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "tw-quickstart-"));
  try {
    // Ottie's packages, as they would be published.
    const pkgs = join(work, "pkgs");
    mkdirSync(pkgs);
    for (const folder of ["packages", "plugins"]) {
      for (const name of readdirSync(join(ROOT, folder))) {
        const file = join(ROOT, folder, name, "package.json");
        if (existsSync(file) && !JSON.parse(readFileSync(file, "utf8")).private) {
          run("pnpm", ["pack", "--pack-destination", pkgs], join(ROOT, folder, name));
        }
      }
    }
    const tarball = Object.fromEntries(
      readdirSync(pkgs).map((f) => {
        const manifest = JSON.parse(
          execFileSync("tar", ["-xzOf", join(pkgs, f), "package/package.json"], { encoding: "utf8" }),
        );
        return [manifest.name, `file:${join(pkgs, f)}`];
      }),
    );

    // The CLI, installed the way the install script does it (one folder), and put on PATH.
    const cli = join(work, "cli");
    mkdirSync(cli);
    writeFileSync(join(cli, "package.json"), JSON.stringify({ private: true }));
    run(
      "npm",
      ["install", "--no-audit", "--no-fund", "--loglevel=error", ...readdirSync(pkgs).map((f) => join(pkgs, f))],
      cli,
    );
    const env = { PATH: `${join(cli, "node_modules", ".bin")}:${process.env.PATH}` };

    // 1. ottie init my-first-automation
    const init = run("ottie", ["init", "my-first-automation"], work, env);
    expectIn(init, "create flows/submit-invoice.ts", "ottie init");
    const project = join(work, "my-first-automation");

    // 2. npm install (Ottie's packages from the tarballs; the rest from npm)
    const pkgFile = join(project, "package.json");
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
    for (const dep of Object.keys(pkg.dependencies)) pkg.dependencies[dep] = tarball[dep];
    for (const dep of Object.keys(pkg.devDependencies ?? {})) pkg.devDependencies[dep] = tarball[dep];
    pkg.overrides = Object.fromEntries(
      Object.entries(tarball).filter(([name]) => name.startsWith("@ottie-ai/") || name === "ottie"),
    );
    writeFileSync(pkgFile, JSON.stringify(pkg, null, 2));
    run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], project, env);

    // 3. PORTAL_API_KEY=demo-key npm start
    const start = run("npm", ["start"], project, { ...env, PORTAL_API_KEY: "demo-key" });
    expectIn(start, "status: completed", "npm start");
    expectIn(start, "model_calls: 0", "npm start");
    expectIn(start, 'result: "Invoice INV-1001 submitted for 250.00"', "npm start");
    if (start.includes("demo-key")) throw new Error("npm start printed the secret's value");

    // 4. npm test
    const test = run("npm", ["test"], project, env);
    expectIn(test, "pass 2", "npm test");

    // 5. ottie runs
    const runs = run("ottie", ["runs"], project, env);
    expectIn(runs, "completed", "ottie runs");

    // 6. A trace of a run
    const traced = run(
      "ottie",
      ["run", "flows/submit-invoice.ts", "--input-file", "inputs/invoice.json", "--trace"],
      project,
      { ...env, PORTAL_API_KEY: "demo-key" },
    );
    expectIn(traced, "status: completed", "ottie run --trace");
    expectIn(traced, "trace:", "ottie run --trace");
    const traceDir = /trace:\s*(\S+)/.exec(traced)?.[1];
    if (!traceDir || !existsSync(resolve(project, traceDir))) throw new Error(`no trace bundle at ${traceDir}`);

    console.log("PASS  quickstart: init, install, start, test, runs and trace all work as the page says");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`quickstart FAILED: ${error.message}\n${error.stdout ?? ""}${error.stderr ?? ""}`);
    process.exitCode = 1;
  });
}
