import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "ottie";
import { createRuntime } from "@ottie-ai/sdk";
import * as objectStyle from "./flow.js";
import * as functionStyle from "./flow-steps.js";
import { createExitKernel } from "./kernel.js";

// Phase 0 exit check: "Hybrid flow (web fixture → macOS fixture app) runs green on macOS in a local run."
// Runs only on macOS, with the Accessibility permission granted (AGENTS.md §7: it acts only on the fixture app it
// launches, closes it, and saves screenshots of nothing but the windows Ottie launched).
// Every check runs twice: on flow.ts (today's API) and on flow-steps.ts (the function style, #228).

const FLOWS = [
  { style: "workflow({ run(ctx) })", file: "flow", hybridInvoice: objectStyle.hybridInvoice },
  { style: "step() + workflow(id, fn)", file: "flow-steps", hybridInvoice: functionStyle.hybridInvoice },
] as const;

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string }>;
  close(): Promise<void>;
}

const SECRET = "tw-phase0-macos-secret-7a2f41";
const here = fileURLToPath(new URL(".", import.meta.url));
const evidence = process.env["OTTIE_EXIT_EVIDENCE_DIR"];
let fixture: Fixture;
let app: { appName: string; bundleId: string };
let work: string;

function running(appName: string): boolean {
  try {
    return execFileSync("pgrep", ["-x", appName], { encoding: "utf8" }).trim().length > 0;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform !== "darwin")("Phase 0 exit: hybrid web → macOS flow (local macOS run)", () => {
  // One desktop and one fixture app for every checkout and agent on this Mac: wait for any other macOS test run.
  let releaseDesktop: (() => void) | undefined;
  beforeAll(async () => {
    const lock = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/lock.mjs")).href)) as {
      acquireDesktopLock(opts: { label: string }): Promise<() => void>;
    };
    releaseDesktop = await lock.acquireDesktopLock({ label: "examples/hybrid-web-desktop/src/desktop.exit.test.ts" });
  }, 11 * 60_000);
  afterAll(() => releaseDesktop?.());

  beforeAll(async () => {
    const web = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
      startWebFixtureServer(): Promise<Fixture>;
    };
    const mac = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/build.mjs")).href)) as {
      buildMacosFixtureApp(): { appName: string; bundleId: string };
    };
    fixture = await web.startWebFixtureServer();
    app = mac.buildMacosFixtureApp();
    work = mkdtempSync(join(tmpdir(), "tw-phase0-exit-mac-"));
    if (evidence) mkdirSync(evidence, { recursive: true });
  });

  afterAll(async () => {
    await fixture?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  for (const { style, file, hybridInvoice } of FLOWS) {
  const tag = file === "flow" ? "" : "-FN";
  const shot = (name: string) => (file === "flow" ? name : name.replace(/\.png$/, `-${file}.png`));

  it(`submits on the web fixture, enters the confirmation in the macOS fixture app, and closes the app (${style})`, async () => {
    const { kernel, web, desktop } = await createExitKernel({ journal: join(work, `hybrid-${file}.db`), secret: SECRET, desktop: true });
    if (!desktop) throw new Error("the desktop driver is required on macOS");
    const permissions = await desktop.getPermissions();
    expect(permissions.accessibility, "grant Accessibility to the terminal or app running this test").toBe("granted");

    // Evidence: just before Ottie closes a window it launched, save a screenshot of that window only.
    // Best effort: window screenshots need the macOS Screen Recording permission, which is not required to pass.
    const shots: Record<string, string> = {};
    const keep = async (name: string, capture: (() => Promise<Uint8Array>) | undefined) => {
      if (!evidence || !capture) return;
      try {
        writeFileSync(join(evidence, name), await capture());
        shots[name] = "saved";
      } catch (error) {
        shots[name] = `not saved: ${error instanceof Error ? error.message : String(error)}`;
      }
    };
    const closePage = web.closePage.bind(web);
    web.closePage = async (id) => {
      await keep(shot("web-portal-final.png"), web.captureScreenshot && (() => web.captureScreenshot?.(id) as Promise<Uint8Array>));
      return closePage(id);
    };
    const closeApp = desktop.closeApp.bind(desktop);
    desktop.closeApp = async (id, options) => {
      await keep(
        shot("macos-fixture-final.png"),
        desktop.captureScreenshot && (() => desktop.captureScreenshot?.(id) as Promise<Uint8Array>),
      );
      return closeApp(id, options);
    };

    try {
      const runtime = createRuntime({ kernel, project: "phase0-exit", environment: "macos-local" });
      const outcome = await runtime.run(
        hybridInvoice,
        { portal: fixture.url, invoice: `INV-HYBRID-1${tag}`, amount: 450, desktop: true, desktopApp: app.bundleId },
        { runId: `hybrid-1${tag}`, trigger: { kind: "test" } },
      );
      expect(outcome, JSON.stringify(outcome)).toMatchObject({
        status: "completed",
        result: {
          portal: expect.stringContaining(`INV-HYBRID-1${tag}`),
          desktop: expect.stringContaining(`Submitted: INV-HYBRID-1${tag}`),
        },
      });
      expect(fixture.submissions.filter((s) => s.invoiceNumber === `INV-HYBRID-1${tag}`)).toHaveLength(1);
      const summary = await runtime.eventSummary(`hybrid-1${tag}`);
      expect(summary).toMatchObject({ model_calls: 0, steps_failed: 0 });
      expect(running(app.appName)).toBe(false); // the app the flow launched was closed
      await kernel.createDriverSecretResolver().resolve("PORTAL_API_SECRET");
      expect(kernel.masker.scanDirectory(work, [SECRET])).toEqual([]);
      if (evidence) {
        writeFileSync(join(evidence, `hybrid-run-${file}.json`), JSON.stringify({ outcome, summary, shots }, null, 2));
        expect(kernel.masker.scanDirectory(evidence, [SECRET])).toEqual([]);
      }
    } finally {
      await kernel.dispose();
      expect(running(app.appName)).toBe(false);
    }
  }, 180_000);

  it(`runs the hybrid web -> macOS flow through \`ottie run\` with plugins loaded from ottie.config.json (PH0-T24, ${style})`, async () => {
    const cliDir = join(work, `cli-hybrid-project-${file}`);
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(
      join(cliDir, "ottie.config.json"),
      JSON.stringify(
        {
          name: "phase0-exit-cli-mac",
          journal: "cli-hybrid.db",
          plugins: ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright", "@ottie-ai/provider-agent-desktop"],
        },
        null,
        2,
      ),
      "utf8",
    );

    const flowDist = resolve(here, `../dist/${file}.js`);
    const stdout: string[] = [];
    const stderr: string[] = [];
    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;
    try {
      const code = await runCli(
        [
          "run",
          flowDist,
          "--export",
          "hybridInvoice",
          "--run-id",
          `exit-cli-hybrid-1${tag}`,
          "--input",
          JSON.stringify({
            portal: fixture.url,
            invoice: `INV-HYBRID-CLI-1${tag}`,
            amount: 450,
            desktop: true,
            desktopApp: app.bundleId,
          }),
          "--json",
        ],
        {
          cwd: cliDir,
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
      );
      expect(code, stderr.join("\n")).toBe(0);
      const parsed = JSON.parse(stdout.join("\n")) as {
        status: string;
        model_calls: number;
        result: { portal: string; desktop: string };
      };
      expect(parsed).toMatchObject({
        status: "completed",
        model_calls: 0,
        result: {
          portal: expect.stringContaining(`INV-HYBRID-CLI-1${tag}`),
          desktop: expect.stringContaining(`Submitted: INV-HYBRID-CLI-1${tag}`),
        },
      });
      expect(stdout.join("\n")).not.toContain(SECRET);
      expect(running(app.appName)).toBe(false);
    } finally {
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
  }, 180_000);
  }
});
