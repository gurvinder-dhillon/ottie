#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Leaves this machine as Taskwright's tests found it (#198):
//
//   node scripts/clean-local.mjs          lists what is left (dry run)
//   node scripts/clean-local.mjs --yes    removes it
//
// - test temp folders older than an hour (tw-*, taskwright-*, Playwright's artifact and profile folders);
// - LaunchServices registrations of the macOS fixture app whose folder is gone (a removed worktree's copy, #196);
// - the desktop test lock, when the process holding it has exited.
// Only Taskwright's own leftovers are touched. Folders younger than an hour may belong to a run in progress.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
export const TEMP_PATTERNS = [/^tw-/, /^taskwright-/, /^playwright-artifacts-/, /^playwright_chromiumdev_profile-/];
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** Test temp folders in `dir` older than `minAgeMs`. */
export function staleTempFolders(dir = tmpdir(), minAgeMs = 60 * 60_000, now = Date.now()) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => TEMP_PATTERNS.some((p) => p.test(name)))
    .map((name) => join(dir, name))
    .filter((path) => {
      try {
        return now - statSync(path).mtimeMs > minAgeMs;
      } catch {
        return false;
      }
    });
}

/** Fixture registrations whose app folder no longer exists. */
export function staleRegistrations(copies) {
  return copies.filter((path) => !existsSync(path));
}

/** The desktop lock folder, if the process that holds it has exited. */
export function staleLock(lockDir) {
  if (!existsSync(lockDir)) return undefined;
  try {
    const { pid } = JSON.parse(readFileSync(join(lockDir, "owner.json"), "utf8"));
    process.kill(pid, 0);
    return undefined; // its owner is alive: a run is in progress
  } catch (error) {
    return error.code === "EPERM" ? undefined : lockDir;
  }
}

async function main() {
  const remove = process.argv.includes("--yes");
  const temp = staleTempFolders();
  let registrations = [];
  let lock;
  if (process.platform === "darwin") {
    const fixture = await import(pathToFileURL(join(ROOT, "fixtures", "macos-app", "build.mjs")).href);
    registrations = staleRegistrations(fixture.registeredFixtureCopies());
    const { DESKTOP_LOCK_DIR } = await import(pathToFileURL(join(ROOT, "fixtures", "macos-app", "lock.mjs")).href);
    lock = staleLock(DESKTOP_LOCK_DIR);
  }

  console.log(`test temp folders older than an hour: ${temp.length}`);
  for (const path of temp) console.log(`  ${path}`);
  console.log(`fixture registrations whose folder is gone: ${registrations.length}`);
  for (const path of registrations) console.log(`  ${path}`);
  console.log(`stale desktop lock: ${lock ?? "none"}`);
  if (!remove) {
    if (temp.length + registrations.length + (lock ? 1 : 0) > 0)
      console.log("dry run: run again with --yes to remove them");
    return;
  }
  for (const path of temp) rmSync(path, { recursive: true, force: true });
  for (const path of registrations) execFileSync(LSREGISTER, ["-u", path], { stdio: "ignore" });
  if (lock) rmSync(lock, { recursive: true, force: true });
  console.log("removed");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
