import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// The machine-wide lock every macOS desktop test takes (fixtures/macos-app/lock.mjs): one desktop session, one
// fixture app, so two test runs (two worktrees or two agents) must take turns. Runs on every OS: it is file locking.

const here = fileURLToPath(new URL(".", import.meta.url));
type Acquire = (opts: { label?: string; timeoutMs?: number; pollMs?: number; dir?: string }) => Promise<() => void>;
const { acquireDesktopLock } = (await import(
  pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href
)) as {
  acquireDesktopLock: Acquire;
};

const root = mkdtempSync(join(tmpdir(), "tw-desktop-lock-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("desktop test lock", () => {
  it("lets one run in at a time; the next waits and then gets it", async () => {
    const dir = join(root, "a.lock");
    const releaseFirst = await acquireDesktopLock({ dir, label: "first" });
    let secondIn = false;
    const second = acquireDesktopLock({ dir, label: "second", pollMs: 20 }).then((release) => {
      secondIn = true;
      return release;
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(secondIn).toBe(false); // still waiting
    releaseFirst();
    const releaseSecond = await second;
    expect(secondIn).toBe(true);
    releaseSecond();
  });

  it("takes over a lock whose owner process is gone", async () => {
    const dir = join(root, "b.lock");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "owner.json"),
      JSON.stringify({ pid: 2 ** 22 + 12345, label: "crashed run", since: "earlier" }),
    );
    const release = await acquireDesktopLock({ dir, timeoutMs: 1_000, pollMs: 20 });
    release();
  });

  it("gives up after its timeout while a live run holds the lock, naming the holder", async () => {
    const dir = join(root, "c.lock");
    const release = await acquireDesktopLock({ dir, label: "long macOS run" });
    await expect(acquireDesktopLock({ dir, timeoutMs: 100, pollMs: 20 })).rejects.toThrow(/long macOS run/);
    release();
  });
});
