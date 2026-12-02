import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { RunIdentity } from "@taskwright/protocol";
import { Journal, RunIdentityMismatchError, createJournalRpcHandler } from "./index.js";

// PH0-T23 / ADR-007 §2.4: run identity on every run and event, and run queries on it.

const dirs: string[] = [];
const journals: Journal[] = [];
afterEach(() => {
  while (journals.length) journals.pop()?.close();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function open(): { journal: Journal; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-identity-"));
  dirs.push(dir);
  const path = join(dir, "journal.db");
  const journal = new Journal(path);
  journals.push(journal);
  return { journal, path };
}

const identity = (over: Partial<RunIdentity> = {}): RunIdentity => ({
  project: "acme-finance",
  environment: "prod",
  flow: { id: "finance.submit-invoice", version: "1.4.0" },
  trigger: { kind: "schedule", id: "nightly" },
  worker: { id: "worker-a:100", host: "worker-a" },
  ...over,
});

const oneStep = async (ctx: Parameters<Parameters<Journal["run"]>[1]>[0]) =>
  ctx.step("only", () => "done", { readOnly: true });

describe("run identity", () => {
  it("records the identity when a run starts and returns it with the run", async () => {
    const { journal } = open();
    await journal.run("r1", oneStep, { identity: identity() });
    expect(journal.getRun("r1")?.identity).toEqual(identity());
    expect(journal.listRuns()[0]?.identity).toEqual(identity());
  });

  it("puts project, environment and flow on every event of the run", async () => {
    const { journal } = open();
    await journal.run("r1", oneStep, { identity: identity() });
    const events = journal.events("r1");
    expect(events.length).toBeGreaterThan(2);
    for (const event of events) {
      expect(event).toMatchObject({ project: "acme-finance", environment: "prod", flow_id: "finance.submit-invoice" });
    }
  });

  it("filters runs by project, environment, flow and status", async () => {
    const { journal } = open();
    await journal.run("a", oneStep, { identity: identity() });
    await journal.run("b", oneStep, { identity: identity({ environment: "staging" }) });
    await journal.run("c", oneStep, { identity: identity({ project: "other" }) });
    await journal.run(
      "d",
      async () => {
        throw new Error("boom");
      },
      { identity: identity() },
    );
    const ids = (filter: Parameters<Journal["listRuns"]>[0]) => journal.listRuns(filter).map((r) => r.runId);
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
    expect(ids({ project: "acme-finance" })).toEqual(["a", "b", "d"]);
    expect(ids({ project: "acme-finance", environment: "prod" })).toEqual(["a", "d"]);
    expect(ids({ environment: "prod", status: "failed" })).toEqual(["d"]);
    expect(ids({ flowId: "nope" })).toEqual([]);
  });

  it("refuses to resume a run under another project, environment or flow, and records the new worker", async () => {
    const { journal } = open();
    expect(
      await journal.run(
        "r",
        async () => {
          throw new Error("crash");
        },
        { identity: identity() },
      ),
    ).toMatchObject({ status: "failed" });
    for (const [field, other] of [
      ["environment", identity({ environment: "dev" })],
      ["project", identity({ project: "other" })],
      ["flow", identity({ flow: { id: "other.flow", version: "1.4.0" } })],
    ] as const) {
      await expect(journal.run("r", oneStep, { identity: other })).rejects.toThrow(RunIdentityMismatchError);
      await expect(journal.run("r", oneStep, { identity: other })).rejects.toThrow(new RegExp(`belongs to ${field}`));
    }
    const resumedBy = identity({ worker: { id: "worker-b:200", host: "worker-b" }, trigger: { kind: "manual" } });
    expect(await journal.run("r", oneStep, { identity: resumedBy })).toMatchObject({ status: "completed" });
    // The run keeps its trigger and flow version; the worker is whoever ran it last.
    expect(journal.getRun("r")?.identity).toEqual(identity({ worker: { id: "worker-b:200", host: "worker-b" } }));
  });

  it("rejects an invalid identity before anything is journaled", async () => {
    const { journal } = open();
    await expect(journal.run("r", oneStep, { identity: identity({ project: "Not Valid" }) })).rejects.toThrow();
    expect(journal.getRun("r")).toBeUndefined();
  });

  it("still reads runs and events written before PH0-T23, and adds an identity when one is resumed", async () => {
    const { journal, path } = open();
    await journal.run("old", async () => {
      throw new Error("crash");
    });
    expect(journal.getRun("old")?.identity).toBeUndefined();
    expect(journal.events("old")[0]).not.toHaveProperty("project");
    await journal.run("old", oneStep, { identity: identity() });
    expect(journal.getRun("old")?.identity).toEqual(identity());
    const raw = new DatabaseSync(path);
    const version = (raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    raw.close();
    expect(version).toBe(4);
  });

  it("accepts the identity over the journal RPC (a Python run)", () => {
    const { journal } = open();
    const handle = createJournalRpcHandler(journal);
    expect(
      handle({ jsonrpc: "2.0", id: 1, method: "journal/runBegin", params: { runId: "py", identity: identity() } }),
    ).toMatchObject({ result: { status: "running" } });
    expect(journal.getRun("py")?.identity).toEqual(identity());
    expect(
      handle({
        jsonrpc: "2.0",
        id: 2,
        method: "journal/runBegin",
        params: { runId: "py2", identity: { project: "x" } },
      }),
    ).toMatchObject({ error: { code: -32602 } });
  });
});
