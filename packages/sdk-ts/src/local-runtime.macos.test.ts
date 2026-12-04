import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalRuntime, newRunId, summarizeRunEvents, workflow, z } from "./index.js";

interface BuiltFixture {
  appName: string;
  bundleId: string;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const SECRET = "tw-local-rt-mac-secret-55f2";

function fixturePids(appName: string): number[] {
  try {
    return execFileSync("pgrep", ["-x", appName], { encoding: "utf8" }).split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

describe.skipIf(process.platform !== "darwin")("createLocalRuntime on macOS desktop (PH1-T42)", () => {
  let releaseDesktop: (() => void) | undefined;
  beforeAll(async () => {
    const lock = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href)) as {
      acquireDesktopLock(opts: { label: string }): Promise<() => void>;
    };
    releaseDesktop = await lock.acquireDesktopLock({ label: "packages/sdk-ts/src/local-runtime.macos.test.ts" });
  }, 11 * 60_000);
  afterAll(() => releaseDesktop?.());

  let fixture: BuiltFixture;
  beforeAll(async () => {
    const mod = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/build.mjs")).href)) as {
      buildMacosFixtureApp(): BuiltFixture;
    };
    fixture = mod.buildMacosFixtureApp();
  }, 120_000);

  it("runs a desktop flow end to end with only @taskwright/sdk imported", async () => {
    expect(fixturePids(fixture.appName)).toEqual([]);
    const dir = mkdtempSync(resolve(tmpdir(), "tw-local-rt-mac-"));
    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;

    const desktopFlow = workflow({
      id: "local.macos-invoice",
      input: z.object({ bundleId: z.string(), invoice: z.string() }),
      async run(ctx, input) {
        const app = await ctx.desktop.launch(input.bundleId);
        return ctx.step("submit-desktop", async () => {
          await app.locator("id=invoice-number").fill(input.invoice);
          await app.locator("id=invoice-amount").fill("88.00");
          await app.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
          await app.locator("id=submit-invoice").click();
          const status = app.locator("id=submission-status");
          await status.waitFor({ hasText: `Submitted: ${input.invoice}`, timeoutMs: 10_000 });
          return status.textContent();
        });
      },
    });

    try {
      await using runtime = await createLocalRuntime({ cwd: dir, project: "quickstart-mac" });
      const runId = newRunId();
      const outcome = await runtime.run(
        desktopFlow,
        { bundleId: fixture.bundleId, invoice: "INV-LOCAL-MAC-1" },
        { runId },
      );
      expect(outcome).toMatchObject({ status: "completed" });
      if (outcome.status === "completed") {
        expect(outcome.result).toContain("INV-LOCAL-MAC-1");
        expect(outcome.result).not.toContain(SECRET);
      }
      const events = await runtime.events(runId);
      expect(summarizeRunEvents(events, runId).model_calls).toBe(0);
      expect(JSON.stringify(events)).not.toContain(SECRET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
    expect(fixturePids(fixture.appName)).toEqual([]);
  }, 60_000);
});
