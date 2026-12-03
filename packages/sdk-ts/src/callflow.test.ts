import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import type { FaultPoint } from "@taskwright/journal";
import { ChildRunFailedError, createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

// PH1-T37: ctx.callFlow runs another flow as a durable child run.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup(db: string, faultInjection?: (step: string, point: FaultPoint) => void) {
  const kernel = new TaskwrightKernel();
  await kernel.registerPlugin(journalExecutorPlugin({ path: db, ...(faultInjection ? { faultInjection } : {}) }));
  return { kernel, runtime: createRuntime({ kernel, project: "acme", environment: "test" }) };
}

function newDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-callflow-"));
  dirs.push(dir);
  return join(dir, "journal.db");
}

/** A ledger standing in for a payment system: every charge is a side effect we must never repeat. */
function flows(ledger: { charges: string[]; notified: number; failNextCharge: boolean }, protectCharge = true) {
  const charge = workflow({
    id: "finance.charge",
    version: "1.2.0",
    input: z.object({ invoice: z.string(), amount: z.number() }),
    async run(ctx, input) {
      const receipt = await ctx.step(
        "charge",
        () => {
          if (ledger.failNextCharge) {
            ledger.failNextCharge = false;
            throw new Error("card declined");
          }
          ledger.charges.push(input.invoice);
          return `rcpt-${input.invoice}`;
        },
        protectCharge
          ? { check: () => (ledger.charges.includes(input.invoice) ? `rcpt-${input.invoice}` : undefined) }
          : {},
      );
      return { receipt, amount: input.amount };
    },
  });
  const invoice = workflow({
    id: "finance.invoice",
    input: z.object({ invoice: z.string() }),
    async run(ctx, input) {
      const paid = await ctx.callFlow("pay", charge, { invoice: input.invoice, amount: 42 });
      await ctx.step(
        "notify",
        () => {
          ledger.notified++;
          return true;
        },
        { idempotencyKey: `notify-${input.invoice}` },
      );
      return { invoice: input.invoice, receipt: paid.receipt };
    },
  });
  return { charge, invoice };
}

describe("ctx.callFlow (PH1-T37)", () => {
  it("runs the child as its own run with a derived id and a flow trigger, and returns its typed result", async () => {
    const ledger = { charges: [] as string[], notified: 0, failNextCharge: false };
    const { invoice } = flows(ledger);
    const { kernel, runtime } = await setup(newDb());
    try {
      const outcome = await runtime.run(invoice, { invoice: "INV-1" }, { runId: "parent-1" });
      expect(outcome).toMatchObject({ status: "completed", result: { invoice: "INV-1", receipt: "rcpt-INV-1" } });

      const children = await runtime.children("parent-1");
      expect(children).toHaveLength(1);
      expect(children[0]).toMatchObject({
        runId: "parent-1/pay",
        status: "completed",
        identity: {
          project: "acme",
          environment: "test",
          flow: { id: "finance.charge", version: "1.2.0" },
          trigger: { kind: "flow", id: "parent-1" },
        },
      });
      expect(ledger.charges).toEqual(["INV-1"]);

      // Running the parent again replays everything: the child is never run again.
      const again = await runtime.run(invoice, { invoice: "INV-1" }, { runId: "parent-1" });
      expect(again).toMatchObject({ status: "completed", resumed: true });
      expect(ledger).toMatchObject({ charges: ["INV-1"], notified: 1 });
    } finally {
      await kernel.dispose();
    }
  });

  it("fails the parent with ChildRunFailedError, and a rerun retries the child, then continues the parent", async () => {
    const ledger = { charges: [] as string[], notified: 0, failNextCharge: true };
    const { invoice } = flows(ledger);
    const { kernel, runtime } = await setup(newDb());
    try {
      const failed = await runtime.run(invoice, { invoice: "INV-2" }, { runId: "parent-2" });
      expect(failed).toMatchObject({ status: "failed", step: "pay" });
      expect(failed.status === "failed" && failed.error).toContain('child run "parent-2/pay" failed at step "charge"');
      expect(failed.status === "failed" && failed.error).toContain("card declined");
      expect(await runtime.children("parent-2")).toMatchObject([{ status: "failed" }]);

      const retried = await runtime.run(invoice, { invoice: "INV-2" }, { runId: "parent-2" });
      expect(retried).toMatchObject({ status: "completed", result: { receipt: "rcpt-INV-2" } });
      expect(ledger).toMatchObject({ charges: ["INV-2"], notified: 1 });
    } finally {
      await kernel.dispose();
    }
  });

  it("exposes ChildRunFailedError to flow code that wants to handle it", async () => {
    const ledger = { charges: [] as string[], notified: 0, failNextCharge: true };
    const { charge } = flows(ledger);
    const tolerant = workflow({
      id: "finance.tolerant",
      input: z.object({}),
      async run(ctx) {
        try {
          await ctx.callFlow("pay", charge, { invoice: "INV-3", amount: 1 });
          return "paid";
        } catch (error) {
          return error instanceof ChildRunFailedError ? `declined: ${error.childRunId}` : "other";
        }
      },
    });
    const { kernel, runtime } = await setup(newDb());
    try {
      expect(await runtime.run(tolerant, {}, { runId: "parent-3" })).toMatchObject({
        status: "completed",
        result: "declined: parent-3/pay",
      });
    } finally {
      await kernel.dispose();
    }
  });

  it("pauses the parent when the child pauses, and resolving the child releases the parent", async () => {
    const ledger = { charges: [] as string[], notified: 0, failNextCharge: false };
    const { invoice } = flows(ledger, false); // charge has no check: an interrupted charge must pause
    const db = newDb();

    // First attempt: the process "dies" right after the charge went through, before it was journaled.
    const crashing = await setup(db, (step, point) => {
      if (step === "charge" && point === "after-body") throw new Error("simulated crash");
    });
    try {
      expect(await crashing.runtime.run(invoice, { invoice: "INV-4" }, { runId: "parent-4" })).toMatchObject({
        status: "failed",
      });
    } finally {
      await crashing.kernel.dispose();
    }
    expect(ledger.charges).toEqual(["INV-4"]);

    const { kernel, runtime } = await setup(db);
    try {
      const paused = await runtime.run(invoice, { invoice: "INV-4" }, { runId: "parent-4" });
      expect(paused).toMatchObject({ status: "paused", step: "pay" });
      expect(paused.status === "paused" && paused.reason).toContain(
        'child run "parent-4/pay" is paused at step "charge"',
      );
      expect(await runtime.children("parent-4")).toMatchObject([{ status: "paused", pausedStep: "charge" }]);

      // A person checks the payment system: the charge did happen. Confirm it on the child only.
      await runtime.resolvePause("parent-4/pay", { step: "charge", result: "rcpt-INV-4" });
      const done = await runtime.run(invoice, { invoice: "INV-4" }, { runId: "parent-4" });
      expect(done).toMatchObject({ status: "completed", result: { receipt: "rcpt-INV-4" } });
      expect(ledger).toMatchObject({ charges: ["INV-4"], notified: 1 }); // charged once
    } finally {
      await kernel.dispose();
    }
  });

  it("nests: a grandchild gets the id parent/child/grandchild and resolving it releases every ancestor", async () => {
    let attempts = 0;
    const leaf = workflow({
      id: "leaf",
      input: z.object({}),
      async run(ctx) {
        return ctx.step(
          "act",
          () => {
            attempts++;
            return "ok";
          },
          { retry: "never" },
        );
      },
    });
    const middle = workflow({
      id: "middle",
      input: z.object({}),
      run: (ctx) => ctx.callFlow("leaf", leaf, {}),
    });
    const top = workflow({
      id: "top",
      input: z.object({}),
      run: (ctx) => ctx.callFlow("middle", middle, {}),
    });
    const db = newDb();
    const crashing = await setup(db, (step, point) => {
      if (step === "act" && point === "after-body") throw new Error("simulated crash");
    });
    await crashing.runtime.run(top, {}, { runId: "top-1" });
    await crashing.kernel.dispose();

    const { kernel, runtime } = await setup(db);
    try {
      expect(await runtime.run(top, {}, { runId: "top-1" })).toMatchObject({ status: "paused", step: "middle" });
      expect((await runtime.children("top-1/middle")).map((r) => r.runId)).toEqual(["top-1/middle/leaf"]);
      await runtime.resolvePause("top-1/middle/leaf", { step: "act", result: "ok" });
      expect(await runtime.run(top, {}, { runId: "top-1" })).toMatchObject({ status: "completed", result: "ok" });
      expect(attempts).toBe(1);
    } finally {
      await kernel.dispose();
    }
  });
});
