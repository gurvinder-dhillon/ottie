import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "ottie";
import { Journal } from "@ottie-ai/journal";
import { createRuntime } from "@ottie-ai/sdk";
import * as objectStyle from "./flow.js";
import * as functionStyle from "./flow-steps.js";
import { createExitKernel } from "./kernel.js";

// Phase 0 exit checks that run in Linux CI (web part, real Chromium): zero model calls, kill mid-run and resume
// without repeating a step, and no artifact containing the injected secret. The desktop part is desktop.exit.test.ts.
// Every check runs twice: on flow.ts (today's API) and on flow-steps.ts (the function style, #228).

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; apiSecret: string }>;
  close(): Promise<void>;
}

const SECRET = "tw-phase0-exit-secret-5d1e8c";
const here = fileURLToPath(new URL(".", import.meta.url));
const runner = resolve(here, "../dist/runner.js");
let fixture: Fixture;
let work: string;
const evidence = process.env["OTTIE_EXIT_EVIDENCE_DIR"];

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  work = mkdtempSync(join(tmpdir(), "tw-phase0-exit-"));
  if (evidence) mkdirSync(evidence, { recursive: true });
});

afterAll(async () => {
  await fixture?.close();
  if (work) rmSync(work, { recursive: true, force: true });
});

const input = (invoice: string) => ({ portal: fixture.url, invoice, amount: 1250, desktop: false });
const submitted = (invoice: string) => fixture.submissions.filter((s) => s.invoiceNumber === invoice).length;

const FLOWS = [
  { style: "workflow({ run(ctx) })", file: "flow", hybridInvoice: objectStyle.hybridInvoice },
  { style: "step() + workflow(id, fn)", file: "flow-steps", hybridInvoice: functionStyle.hybridInvoice },
] as const;

function runInProcess(journal: string, runId: string, invoice: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string }>((done) => {
    const child = spawn(process.execPath, [runner, journal, runId, JSON.stringify(input(invoice))], {
      env: { ...process.env, ...env, OTTIE_EXIT_SECRET: SECRET },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.on("exit", (code, signal) => done({ code, signal, stdout }));
  });
}

describe.each(FLOWS)("Phase 0 exit: web part (Linux CI), $style", ({ file, hybridInvoice }) => {
  const tag = file === "flow" ? "" : "-FN";
  it("runs the flow twice, and the second run's event log records zero model calls", async () => {
    const journal = join(work, `two-runs-${file}.db`);
    const { kernel, web } = await createExitKernel({ journal, secret: SECRET, desktop: false });
    try {
      const runtime = createRuntime({ kernel, project: "phase0-exit", environment: "test" });
      const first = await runtime.run(hybridInvoice, input(`INV-EXIT-1${tag}`), { runId: "first" });
      const second = await runtime.run(hybridInvoice, input(`INV-EXIT-2${tag}`), { runId: "second" });
      expect(first, JSON.stringify(first)).toMatchObject({ status: "completed", result: { portal: expect.stringContaining(`INV-EXIT-1${tag}`) } });
      expect(second).toMatchObject({ status: "completed", resumed: false });
      const summary = await runtime.eventSummary("second");
      expect(summary).toMatchObject({ status: "completed", model_calls: 0, steps_completed: 3 });
      expect((await runtime.events("second")).every((e) => e.model_calls === 0)).toBe(true);
      expect([submitted(`INV-EXIT-1${tag}`), submitted(`INV-EXIT-2${tag}`)]).toEqual([1, 1]);
      // The counter is live: a model call would have been counted.
      const probe = new Journal(join(work, `counter-${file}.db`));
      probe.beginRun("probe");
      probe.recordEvent("probe", { type: "model.called", model: "any" });
      expect(probe.eventSummary("probe").model_calls).toBe(1);
      probe.close();
      if (evidence) writeFileSync(join(evidence, `second-run-events-${file}.json`), JSON.stringify(await runtime.events("second"), null, 2));
      expect(await web.listTargets()).toEqual([]);
    } finally {
      await kernel.dispose();
    }
  }, 120_000);

  it("is killed mid-run, resumes from the last completed step, and no step's side effect happens twice", async () => {
    const journal = join(work, `killed-${file}.db`);
    const killed = await runInProcess(journal, "killed-run", `INV-EXIT-KILL${tag}`, { OTTIE_EXIT_KILL: "checkpoint", OTTIE_EXIT_FLOW: file });
    expect(killed.signal).toBe("SIGKILL");
    expect(submitted(`INV-EXIT-KILL${tag}`)).toBe(1);

    const resumed = await runInProcess(journal, "killed-run", `INV-EXIT-KILL${tag}`, { OTTIE_EXIT_FLOW: file });
    expect(resumed.code).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ status: "completed", resumed: true });
    expect(submitted(`INV-EXIT-KILL${tag}`)).toBe(1); // the side-effect counter: the portal saw one submission

    const j = new Journal(journal);
    const steps = Object.fromEntries(j.steps("killed-run").map((s) => [s.name, s]));
    const events = j.events("killed-run");
    j.close();
    expect(steps["submit-to-portal"]).toMatchObject({ status: "done", attempts: 1 }); // never re-run
    expect(steps["checkpoint"]).toMatchObject({ status: "done", attempts: 2 }); // read-only: ran again after the kill
    expect(events.filter((e) => e.type === "step.replayed").map((e) => e.step)).toContain("submit-to-portal");
    if (evidence) writeFileSync(join(evidence, `killed-run-events-${file}.json`), JSON.stringify(events, null, 2));
  }, 120_000);

  it("leaves no artifact containing the injected secret, although the portal really received it", async () => {
    expect(fixture.submissions.some((s) => s.apiSecret === SECRET)).toBe(true); // it was typed, by the driver
    const { kernel } = await createExitKernel({ journal: join(work, `scan-${file}.db`), secret: SECRET, desktop: false });
    try {
      await kernel.createDriverSecretResolver().resolve("PORTAL_API_SECRET");
      // Every file the runs wrote: journals (and their WAL files), saved outputs and evidence.
      expect(kernel.masker.scanDirectory(work, [SECRET])).toEqual([]);
      if (evidence) expect(kernel.masker.scanDirectory(evidence, [SECRET])).toEqual([]);
    } finally {
      await kernel.dispose();
    }
  }, 60_000);

  it("runs the exit flow through `ottie run` with plugins loaded from ottie.config.json (PH0-T24)", async () => {
    const cliDir = join(work, `cli-web-project-${file}`);
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(
      join(cliDir, "ottie.config.json"),
      JSON.stringify(
        {
          name: "phase0-exit-cli",
          journal: "cli.db",
          plugins: ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright"],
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
          `exit-cli-web-1${tag}`,
          "--input",
          JSON.stringify(input(`INV-EXIT-CLI-1${tag}`)),
          "--json",
        ],
        {
          cwd: cliDir,
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
      );
      expect(code, stderr.join("\n")).toBe(0);
      const parsed = JSON.parse(stdout.join("\n")) as { status: string; model_calls: number; result: { portal: string } };
      expect(parsed).toMatchObject({
        status: "completed",
        model_calls: 0,
        result: { portal: expect.stringContaining(`INV-EXIT-CLI-1${tag}`) },
      });
      expect(stdout.join("\n")).not.toContain(SECRET);
      expect(submitted(`INV-EXIT-CLI-1${tag}`)).toBe(1);
    } finally {
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
  }, 120_000);
});
