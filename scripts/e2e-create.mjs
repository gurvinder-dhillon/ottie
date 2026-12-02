#!/usr/bin/env node
// End-to-end check for create-taskwright (PH0-T19). Run it after `pnpm build`. For each template, this script:
//   1. packs @taskwright/protocol and @taskwright/core into tarballs, as they would be published;
//   2. generates a project outside the repository (so no workspace:* ranges);
//   3. installs it with pnpm --offline (from the local store, nothing downloaded), pointing the Taskwright
//      packages at those tarballs;
//   4. runs the generated project's own `test` and `build` scripts.
// Exit 0 means a user's `npm create taskwright` project installs, passes its tests and builds.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "tw-e2e-create-"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try {
  const tgz = join(work, "tgz");
  const tarball = {};
  for (const pkg of ["protocol", "core"]) {
    run("pnpm", ["pack", "--pack-destination", tgz], join(ROOT, "packages", pkg));
    const name = readdirSync(tgz).find((f) => f.startsWith(`taskwright-${pkg}-`));
    tarball[`@taskwright/${pkg}`] = `file:${join(tgz, name)}`;
  }
  const { templates } = await import(join(ROOT, "packages", "create-taskwright", "index.mjs"));
  for (const template of templates()) {
    const name = `e2e-${template}`;
    const out = join(work, name);
    run(process.execPath, [join(ROOT, "packages", "create-taskwright", "index.mjs"), template, name], work);
    const file = join(out, "package.json");
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    for (const deps of [pkg.dependencies, pkg.devDependencies]) {
      for (const dep of Object.keys(deps ?? {})) if (tarball[dep]) deps[dep] = tarball[dep];
    }
    writeFileSync(file, JSON.stringify(pkg, null, 2));
    // @taskwright/core's own dependency on protocol must resolve to the tarball too.
    writeFileSync(
      join(out, "pnpm-workspace.yaml"),
      // esbuild (used by Vitest) is allowed its install script, as in the repository's own pnpm-workspace.yaml.
      `overrides:\n  "@taskwright/protocol": "${tarball["@taskwright/protocol"]}"\nallowBuilds:\n  esbuild: true\n`,
    );
    // Use --prefer-offline: on a fresh CI runner, `pnpm install --frozen-lockfile` does not populate registry metadata cache.
    run("pnpm", ["install", "--prefer-offline"], out);
    const test = run("pnpm", ["test"], out);
    run("pnpm", ["build"], out);
    const tests = /Tests\s+(\d+) passed/.exec(test)?.[1];
    console.log(`PASS  ${template}: generated outside the repo, installed from tarballs, ${tests} tests passed, built`);
  }
} catch (error) {
  console.error(`e2e create FAILED: ${error.message}\n${error.stdout ?? ""}${error.stderr ?? ""}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
