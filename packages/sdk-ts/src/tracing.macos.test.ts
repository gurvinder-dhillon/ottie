import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createAgentDesktopProvider } from "@taskwright/provider-agent-desktop";
import { readTraceBundle, readTreeDiff } from "@taskwright/trace";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

// PH1-T09 on macOS, run locally (AGENTS.md rule 3): a desktop flow's trace has trees and diffs for every step, and no
// screenshot once a secret was typed (agent-desktop cannot redact one), so no secret reaches the bundle.

const here = fileURLToPath(new URL(".", import.meta.url));
const SECRET = "tw-trace-macos-secret-0d93f2";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}
const fixturePids = (name: string): string[] => {
  try {
    return execFileSync("pgrep", ["-x", name], { encoding: "utf8" }).split(/\s+/).filter(Boolean);
  } catch {
    return [];
  }
};

describe.skipIf(process.platform !== "darwin")("trace bundles for a desktop flow on macOS (PH1-T09)", () => {
  // One desktop and one fixture app for every checkout and agent on this Mac: wait for any other macOS test run.
  let releaseDesktop: (() => void) | undefined;
  beforeAll(async () => {
    const lock = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href)) as {
      acquireDesktopLock(opts: { label: string }): Promise<() => void>;
    };
    releaseDesktop = await lock.acquireDesktopLock({ label: "packages/sdk-ts/src/tracing.macos.test.ts" });
  }, 11 * 60_000);
  afterAll(() => releaseDesktop?.());

  let fixture: { appName: string; bundleId: string };
  let dir: string;

  beforeAll(async () => {
    const mod = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/build.mjs")).href)) as {
      buildMacosFixtureApp(): { appName: string; bundleId: string };
    };
    fixture = mod.buildMacosFixtureApp();
    dir = mkdtempSync(join(tmpdir(), "tw-trace-macos-"));
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("records trees, diffs and code locations, and skips screenshots after a secret", async () => {
    const flow = workflow({
      id: "finance.desktop-invoice",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        const app = await ctx.desktop.launch(fixture.bundleId);
        await ctx.step("enter-invoice", async () => {
          await app.locator("id=invoice-number").fill(input.invoice);
          await app.locator("id=invoice-amount").fill("12.00");
          return true;
        });
        return ctx.step("submit", async () => {
          await app.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
          await app.locator("id=submit-invoice").click();
          const status = app.locator("id=submission-status");
          await status.waitFor({ hasText: input.invoice, timeoutMs: 10_000 });
          return status.textContent();
        });
      },
    });
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(
        definePlugin({
          id: "s",
          provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
        }),
      );
      const driver = createAgentDesktopProvider({ secretResolver: kernel.createDriverSecretResolver() });
      await kernel.registerPlugin(definePlugin({ id: "provider-agent-desktop", provides: { driver } }));
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
      const runtime = createRuntime({ kernel, trace: { dir: join(dir, "traces") } });
      const outcome = await runtime.run(flow, { invoice: "INV-TRACE-MAC" }, { runId: "mac-1" });
      expect(outcome.status).toBe("completed");
    } finally {
      await kernel.dispose();
    }
    expect(fixturePids(fixture.appName)).toEqual([]);

    const bundle = readTraceBundle(join(dir, "traces", "mac-1"));
    const [enter, submit] = bundle.manifest.attempts[0]?.steps ?? [];
    expect(enter?.location).toMatch(/^src\/tracing\.macos\.test\.ts:\d+:\d+$/);
    const before = enter?.captures[0];
    expect(before?.tree).toBeDefined();
    // Screen Recording may be off on a developer Mac: then the skip reason is recorded instead of failing the run.
    expect(before?.screenshot ?? before?.screenshot_skipped).toBeDefined();
    const after = submit?.captures[0];
    expect(after?.screenshot).toBeUndefined();
    expect(after?.screenshot_skipped).toContain("cannot redact");
    const diff = readTreeDiff(bundle.dir, after?.diff ?? "");
    expect([...diff.added, ...diff.changed.map((c) => c.path)].some((p) => p.includes("submission-status"))).toBe(true);
    for (const file of files(bundle.dir)) expect(readFileSync(file).includes(SECRET), file).toBe(false);
    console.log(
      `[PH1-T09 macOS] steps=${bundle.manifest.attempts[0]?.steps.length} first screenshot=${before?.screenshot ?? before?.screenshot_skipped} ` +
        `diff after submit: +${after?.diff_counts?.added} ~${after?.diff_counts?.changed} -${after?.diff_counts?.removed}`,
    );
  }, 120_000);
});
