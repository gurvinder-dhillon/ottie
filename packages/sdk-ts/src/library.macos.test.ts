import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { desktop, secrets } from "./index.js";

// PH1-T35 library mode on macOS, run locally on a developer Mac (AGENTS.md rule 3): launch the fixture app with no
// kernel, journal or config, fill and read it, and leave no fixture process running.

interface BuiltFixture {
  appName: string;
  bundleId: string;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const SECRET = "tw-library-macos-secret-41b7e9";

function fixturePids(appName: string): number[] {
  try {
    return execFileSync("pgrep", ["-x", appName], { encoding: "utf8" }).split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

describe.skipIf(process.platform !== "darwin")("@taskwright/sdk library mode on macOS (PH1-T35)", () => {
  // One desktop and one fixture app for every checkout and agent on this Mac: wait for any other macOS test run.
  let releaseDesktop: (() => void) | undefined;
  beforeAll(async () => {
    const lock = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href)) as {
      acquireDesktopLock(opts: { label: string }): Promise<() => void>;
    };
    releaseDesktop = await lock.acquireDesktopLock({ label: "packages/sdk-ts/src/library.macos.test.ts" });
  }, 11 * 60_000);
  afterAll(() => releaseDesktop?.());

  let fixture: BuiltFixture;

  beforeAll(async () => {
    const mod = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/build.mjs")).href)) as {
      buildMacosFixtureApp(): BuiltFixture;
    };
    fixture = mod.buildMacosFixtureApp();
  }, 120_000);

  it("fills and reads the fixture app with `await using`, then quits it", async () => {
    expect(fixturePids(fixture.appName)).toEqual([]); // never act on an instance we did not launch (AGENTS.md §7)
    process.env["PORTAL_API_SECRET"] = SECRET;
    try {
      await using app = await desktop.launch(fixture.bundleId);
      expect(fixturePids(fixture.appName)).toHaveLength(1);
      await app.locator("id=invoice-number").fill("INV-LIB-MAC-1");
      await app.locator("id=invoice-amount").fill("77.00");
      await app.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"));
      await app.locator("id=submit-invoice").click();
      const status = app.locator("id=submission-status");
      await status.waitFor({ hasText: "Submitted: INV-LIB-MAC-1", timeoutMs: 10_000 });
      const text = await status.textContent();
      expect(text).toContain("INV-LIB-MAC-1");
      expect(text).toContain("secret-set");
      expect(text).not.toContain(SECRET);
    } finally {
      delete process.env["PORTAL_API_SECRET"];
    }
    for (let i = 0; i < 50 && fixturePids(fixture.appName).length > 0; i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(fixturePids(fixture.appName)).toEqual([]);
  }, 120_000);
});
