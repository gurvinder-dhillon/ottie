import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Journal, PauseRequestError } from "@taskwright/journal";
import { runCli } from "./cli.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taskwright-cli-reports-"));
  dirs.push(dir);
  return dir;
}

async function seedJournal(dbPath: string): Promise<void> {
  let clock = new Date("2026-04-01T10:00:00.000Z");
  const journal = new Journal(dbPath, { now: () => clock });
  try {
    await journal.run(
      "rep-1",
      async (wf) => {
        await wf.step("fetch", () => "ok", { readOnly: true });
        return "done";
      },
      {
        identity: {
          project: "billing",
          environment: "prod",
          flow: { id: "invoice-sync", version: "1.0.0" },
          trigger: { kind: "schedule", id: "nightly" },
          worker: { id: "w1", host: "h1" },
        },
      },
    );
    journal.recordEvent("rep-1", {
      type: "model.called",
      model: "claude-sonnet-4-6",
      input_tokens: 1000,
      output_tokens: 200,
      cost_usd: 0.015,
    });
    journal.recordEvent("rep-1", { type: "run.completed", duration_ms: 420 });

    clock = new Date("2026-04-02T10:00:00.000Z");
    await journal.run(
      "rep-2",
      async (wf) => {
        await wf.step("submit", () => {
          throw new Error('gateway error: "timeout", retry later\nline2');
        });
        return "unreachable";
      },
      {
        identity: {
          project: "billing",
          environment: "staging",
          flow: { id: "invoice-sync", version: "1.0.0" },
          trigger: { kind: "cli" },
          worker: { id: "w1", host: "h1" },
        },
      },
    );

    clock = new Date("2026-04-03T10:00:00.000Z");
    await journal.run(
      "rep-3",
      async (wf) => {
        await wf.step("approve", () => {
          throw new PauseRequestError("needs review, urgent");
        });
        return "unreachable";
      },
      {
        identity: {
          project: "ops",
          environment: "prod",
          flow: { id: "payout", version: "2.0.0" },
          trigger: { kind: "flow", id: "rep-1" },
          worker: { id: "w1", host: "h1" },
        },
      },
    );
  } finally {
    journal.close();
  }
}

async function execCli(cwd: string, args: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  return { code, out, err };
}

describe("taskwright runs queries and CSV reports (PH1-T24)", () => {
  it("filters runs with --project, --env, --flow, --status, --since, --until, --limit and outputs --json", async () => {
    const dir = makeDir();
    const db = join(dir, "journal.db");
    await seedJournal(db);

    const byFlow = await execCli(dir, ["runs", "--db", db, "--flow", "invoice-sync", "--json"]);
    expect(byFlow.code).toBe(0);
    const parsedFlow = JSON.parse(byFlow.out.join("\n")) as Array<{
      runId: string;
      model_calls: number;
      cost_usd?: number;
      duration_ms?: number;
    }>;
    expect(parsedFlow.map((r) => r.runId)).toEqual(["rep-1", "rep-2"]);
    expect(parsedFlow[0]?.model_calls).toBe(1);
    expect(parsedFlow[0]?.cost_usd).toBe(0.015);
    expect(parsedFlow[0]?.duration_ms).toBe(420);

    const byWindow = await execCli(dir, [
      "runs",
      "--db",
      db,
      "--since",
      "2026-04-02T00:00:00Z",
      "--until",
      "2026-04-02T23:59:59Z",
      "--json",
    ]);
    expect(byWindow.code).toBe(0);
    expect((JSON.parse(byWindow.out.join("\n")) as Array<{ runId: string }>).map((r) => r.runId)).toEqual(["rep-2"]);

    const limited = await execCli(dir, ["runs", "--db", db, "--limit", "1", "--json"]);
    expect(limited.code).toBe(0);
    expect((JSON.parse(limited.out.join("\n")) as Array<{ runId: string }>).map((r) => r.runId)).toEqual(["rep-1"]);
  });

  it("exports runs, steps, and events as RFC-4180 CSV", async () => {
    const dir = makeDir();
    const db = join(dir, "journal.db");
    await seedJournal(db);

    const runsCsv = await execCli(dir, ["runs", "--db", db, "--csv"]);
    expect(runsCsv.code).toBe(0);
    const runLines = runsCsv.out.join("\n").split("\n");
    expect(runLines[0]).toBe(
      "run_id,status,project,environment,flow_id,flow_version,trigger_kind,trigger_id,model_calls,cost_usd,duration_ms,created_at,updated_at,reason,paused_step",
    );
    expect(runLines[1]).toContain("rep-1,completed,billing,prod,invoice-sync,1.0.0,schedule,nightly,1,0.015,420");
    // Pause reason contains a comma and must be RFC-4180 quoted.
    expect(runsCsv.out.join("\n")).toContain('"needs review, urgent"');

    const stepsCsv = await execCli(dir, ["runs", "--db", db, "--csv", "--steps"]);
    expect(stepsCsv.code).toBe(0);
    const stepsText = stepsCsv.out.join("\n");
    expect(
      stepsText.startsWith(
        "run_id,project,environment,flow_id,seq,name,status,attempts,started_at,finished_at,last_error\n",
      ),
    ).toBe(true);
    expect(stepsText).toContain("rep-1,billing,prod,invoice-sync,0,fetch,done,1");
    // Error with quotes, comma, and newline must be RFC-4180 escaped.
    expect(stepsText).toContain('"gateway error: ""timeout"", retry later\nline2"');

    const eventsCsv = await execCli(dir, ["runs", "--db", db, "--project", "billing", "--csv", "--events"]);
    expect(eventsCsv.code).toBe(0);
    const eventsText = eventsCsv.out.join("\n");
    expect(
      eventsText.startsWith(
        "run_id,seq,ts,type,project,environment,flow_id,step,attempt,duration_ms,action,selector,model,model_calls,input_tokens,output_tokens,cost_usd,error_code,error\n",
      ),
    ).toBe(true);
    expect(eventsText).toContain("model.called,billing,prod,invoice-sync");
    expect(eventsText).toContain("claude-sonnet-4-6,1,1000,200,0.015");
    expect(eventsText).not.toContain("rep-3");

    // Single-run CSV exports
    const singleSteps = await execCli(dir, ["runs", "rep-1", "--db", db, "--csv", "--steps"]);
    expect(singleSteps.code).toBe(0);
    expect(singleSteps.out.join("\n").split("\n")).toHaveLength(2);
  });

  it("rejects conflicting or invalid flags cleanly", async () => {
    const dir = makeDir();
    const db = join(dir, "journal.db");
    await seedJournal(db);

    const bothFormats = await execCli(dir, ["runs", "--db", db, "--json", "--csv"]);
    expect(bothFormats.code).toBe(1);
    expect(bothFormats.err.join("\n")).toMatch(/--json and --csv/);

    const bothViews = await execCli(dir, ["runs", "--db", db, "--csv", "--steps", "--events"]);
    expect(bothViews.code).toBe(1);
    expect(bothViews.err.join("\n")).toMatch(/--steps and --events/);

    const badLimit = await execCli(dir, ["runs", "--db", db, "--limit", "-5"]);
    expect(badLimit.code).toBe(1);
    expect(badLimit.err.join("\n")).toMatch(/--limit/);

    const badSince = await execCli(dir, ["runs", "--db", db, "--since", "not-a-timestamp"]);
    expect(badSince.code).toBe(1);
    expect(badSince.err.join("\n")).toMatch(/since/i);
  });
});
