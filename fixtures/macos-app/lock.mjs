// A machine-wide lock for macOS desktop tests. There is one desktop session and one fixture app
// (TaskwrightFixture, bundle id dev.taskwright.fixture.macos): two test runs at once, from two worktrees or two
// agents, would see each other's app instance, and the tests rightly refuse to act on an app they did not launch
// (AGENTS.md §7). Every macOS test takes this lock before launching the fixture app and releases it afterwards; a
// second run waits for it.
//
// The lock is a directory (mkdir is atomic) holding the owner's pid. A lock whose owner process is gone is stale and
// is taken over, so a crashed test never blocks the next run.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Where the lock lives: one per user, shared by every checkout and worktree. */
export const DESKTOP_LOCK_DIR =
  process.env["TASKWRIGHT_DESKTOP_LOCK"] ?? join(homedir(), ".taskwright", "desktop-tests.lock");

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM"; // exists, owned by someone else
  }
}

function owner(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "owner.json"), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Takes the desktop lock, waiting up to `timeoutMs` for another run to release it. Resolves with a `release`
 * function (call it in afterAll). `label` says who holds it, for the waiting run's message.
 */
export async function acquireDesktopLock({
  label = "macOS desktop test",
  timeoutMs = 10 * 60_000,
  pollMs = 500,
  dir = DESKTOP_LOCK_DIR,
} = {}) {
  mkdirSync(join(dir, ".."), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(
        join(dir, "owner.json"),
        JSON.stringify({ pid: process.pid, label, since: new Date().toISOString() }),
      );
      // agent-desktop keeps its state (ref maps of every snapshot) in AGENT_DESKTOP_HOME, ~/.agent-desktop by default:
      // give this run a throwaway one, removed with the lock, so tests leave nothing in the user's home (#198).
      const ownHome = process.env["AGENT_DESKTOP_HOME"] === undefined;
      const home = ownHome ? mkdtempSync(join(tmpdir(), "tw-agent-desktop-")) : undefined;
      if (home) process.env["AGENT_DESKTOP_HOME"] = home;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (home) {
          delete process.env["AGENT_DESKTOP_HOME"];
          rmSync(home, { recursive: true, force: true });
        }
        if (owner(dir)?.pid === process.pid) rmSync(dir, { recursive: true, force: true });
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const held = owner(dir);
      if (held && !alive(held.pid)) {
        rmSync(dir, { recursive: true, force: true }); // stale: its owner is gone
        continue;
      }
      if (!announced && held) {
        console.log(`[desktop lock] waiting for "${held.label}" (pid ${held.pid}, since ${held.since})`);
        announced = true;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `the macOS desktop is in use by "${held?.label ?? "another test run"}"; gave up after ${timeoutMs} ms`,
        );
      }
      await sleep(pollMs);
    }
  }
}
