import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunIdentity } from "@taskwright/protocol";
import { Journal, PauseRequestError } from "./index.js";

// PH1-T37: the two executor-contract additions that ctx.callFlow builds on (executor contract 0.3.0).

const dirs: string[] = [];
const journals: Journal[] = [];
afterEach(() => {
  while (journals.length) journals.pop()?.close();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function open(): Journal {
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-child-"));
  dirs.push(dir);
  const journal = new Journal(join(dir, "journal.db"));
  journals.push(journal);
  return journal;
}

const identity = (trigger: RunIdentity["trigger"]): RunIdentity => ({
  project: "acme",
  environment: "test",
  flow: { id: "f", version: "1.0.0" },
  trigger,
  worker: { id: "w", host: "h" },
});

describe("executor contract 0.3.0 (PH1-T37)", () => {
  it("a step body throwing PauseRequestError pauses the run at that step, and the pause resolves like any other", async () => {
    const journal = open();
    let waiting = true;
    const flow = async (ctx: Parameters<Parameters<Journal["run"]>[1]>[0]) => {
      const value = await ctx.step("wait-for-child", () => {
        if (waiting) throw new PauseRequestError("child run is paused");
        return "child-done";
      });
      return value;
    };
    const paused = await journal.run("r1", flow);
    expect(paused).toEqual({
      status: "paused",
      runId: "r1",
      step: "wait-for-child",
      reason: "child run is paused",
      resumed: false,
    });
    expect(journal.getRun("r1")).toMatchObject({ status: "paused", pausedStep: "wait-for-child" });
    expect(journal.steps("r1")).toMatchObject([{ name: "wait-for-child", status: "started" }]);
    expect(journal.events("r1").map((e) => e.type)).toContain("run.paused");

    // Still paused until a person resolves it.
    expect(await journal.run("r1", flow)).toMatchObject({ status: "paused", resumed: true });
    waiting = false;
    journal.resolvePause("r1", { step: "wait-for-child", rerun: true });
    expect(await journal.run("r1", flow)).toMatchObject({ status: "completed", result: "child-done" });
  });

  it("listRuns filters by trigger kind and id", async () => {
    const journal = open();
    const done = async () => "ok";
    await journal.run("parent", done, { identity: identity({ kind: "cli" }) });
    await journal.run("parent/a", done, { identity: identity({ kind: "flow", id: "parent" }) });
    await journal.run("parent/b", done, { identity: identity({ kind: "flow", id: "parent" }) });
    await journal.run("other/a", done, { identity: identity({ kind: "flow", id: "other" }) });
    const ids = (filter: Parameters<Journal["listRuns"]>[0]) => journal.listRuns(filter).map((r) => r.runId);
    expect(ids({ triggerKind: "flow", triggerId: "parent" })).toEqual(["parent/a", "parent/b"]);
    expect(ids({ triggerKind: "flow" })).toHaveLength(3);
    expect(ids({ triggerKind: "cli" })).toEqual(["parent"]);
  });
});
