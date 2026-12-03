import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { lockfilePathForFlow, parseLockfile } from "@taskwright/lockfile";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { readTraceBundle } from "@taskwright/trace";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";
import type { RunEvent } from "./index.js";

// PH1-T03, healing rung 1, against UI mutations of the web fixture (web-fixtures CI job). A lockfile is recorded on
// the original page; each mutation breaks one selector, and the flow must recover only when its postCondition passes.

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string }>;
  close(): Promise<void>;
}

const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;
let dir: string;
let flowPath: string;

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-heal-"));
  flowPath = join(dir, "invoice.flow.ts"); // the lockfile lives next to it: invoice.lock.json
});

afterAll(async () => {
  await fixture?.close();
  rmSync(dir, { recursive: true, force: true });
});

type Check = "status" | "none" | "never";

/** Fills the invoice form by id and by label, submits it, and checks the confirmation (or not, or wrongly). */
function invoiceFlow(check: Check) {
  return workflow({
    id: "finance.heal-invoice",
    input: z.object({ url: z.string(), invoice: z.string() }),
    async run(ctx, input) {
      const page = await ctx.web.open(input.url);
      return ctx.step(
        "submit-invoice",
        async () => {
          await page.locator("id=invoice-number").fill(input.invoice);
          await page.locator("role=textbox[name='Amount']").fill("42.00");
          await page.locator("role=button[name='Submit Invoice']").click();
          const status = page.locator("id=submission-status");
          await status.waitFor({ hasText: input.invoice });
          return status.textContent();
        },
        check === "none" ? {} : { postCondition: (text) => check === "status" && text.includes(input.invoice) },
      );
    },
  });
}

async function run(variant: string, invoice: string, check: Check = "status", update = false, traceDir?: string) {
  const kernel = new TaskwrightKernel();
  try {
    await kernel.registerPlugin(
      definePlugin({
        id: "s",
        provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => "" })] },
      }),
    );
    const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
    await kernel.registerPlugin(definePlugin({ id: "playwright", provides: { driver } }));
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    const runtime = createRuntime({ kernel, ...(traceDir ? { trace: { dir: traceDir } } : {}) });
    const url = variant ? `${fixture.url}?variant=${variant}` : fixture.url;
    const runId = `${variant || "original"}-${invoice}`;
    const outcome = await runtime.run(invoiceFlow(check), { url, invoice }, { runId, lockfile: { flowPath, update } });
    const events = await runtime.events(runId);
    return {
      outcome,
      events,
      heals: events.filter((e: RunEvent) => e.type.startsWith("heal.") || e.type === "action.healed"),
    };
  } finally {
    await kernel.dispose();
  }
}

const lockPath = () => lockfilePathForFlow(flowPath);

describe("healing rung 1 on the web fixture (PH1-T03)", () => {
  it("records a lockfile on the original page in update mode (local development)", async () => {
    const { outcome } = await run("", "INV-REC-1", "status", true);
    expect(outcome.status).toBe("completed");
    const lock = parseLockfile(readFileSync(lockPath(), "utf8"));
    expect(Object.keys(lock.entries)).toEqual(
      expect.arrayContaining(["submit-invoice / invoice-number", "submit-invoice / Amount"]),
    );
    expect(lock.entries["submit-invoice / invoice-number"]).toMatchObject({ role: "textbox", name: "Invoice Number" });
  }, 60_000);

  for (const [variant, strategy] of [
    ["renamed-id", "name"],
    ["relabelled", "automation-id"],
    ["moved", "name"],
  ] as const) {
    it(`recovers "${variant}" by ${strategy}, accepts it after the postCondition, and leaves the lockfile alone`, async () => {
      const before = readFileSync(lockPath(), "utf8");
      const invoice = `INV-${variant}`;
      const traces = join(dir, "traces");
      const { outcome, heals } = await run(variant, invoice, "status", false, traces);
      expect(outcome.status).toBe("completed");
      expect(heals.map((e) => [e.type, e.heal_strategy])).toEqual([
        ["action.healed", strategy],
        ["heal.accepted", strategy],
      ]);
      expect(fixture.submissions.at(-1)).toMatchObject({ invoiceNumber: invoice, amount: "42.00" });
      expect(readFileSync(lockPath(), "utf8")).toBe(before); // a run never rewrites the committed lockfile
      // The heal is in the run's trace bundle, for review (and, from Phase 2, a healing pull request).
      const traced = readTraceBundle(join(traces, `${variant}-${invoice}`)).events.map((e) => e.type);
      expect(traced).toEqual(expect.arrayContaining(["action.healed", "heal.accepted"]));
    }, 60_000);
  }

  it("does not heal an ambiguous mutation (two fields with the recorded name)", async () => {
    const { outcome, heals } = await run("ambiguous", "INV-AMB");
    expect(outcome).toMatchObject({ status: "failed", step: "submit-invoice" });
    expect(heals).toEqual([]);
  }, 60_000);

  it("does not use a heal in a step without a postCondition, and reports it as skipped", async () => {
    const { outcome, heals } = await run("renamed-id", "INV-NOCHECK", "none");
    expect(outcome.status).toBe("failed");
    expect(heals.map((e) => e.type)).toEqual(["heal.skipped"]);
    expect(fixture.submissions.some((s) => s.invoiceNumber === "INV-NOCHECK")).toBe(false);
  }, 60_000);

  it("rejects a heal when the step's postCondition is false", async () => {
    const { outcome, heals } = await run("renamed-id", "INV-BADCHECK", "never");
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.status === "failed" && outcome.error).toContain("postCondition");
    expect(heals.map((e) => e.type)).toEqual(["action.healed", "heal.rejected"]);
  }, 60_000);

  it("recovers a redesign that breaks every rung 1 clue by structural diff (rung 2, PH1-T04)", async () => {
    const before = readFileSync(lockPath(), "utf8");
    const { outcome, heals } = await run("redesigned", "INV-REDESIGN");
    expect(outcome.status).toBe("completed");
    expect(heals.map((e) => [e.type, e.heal_strategy])).toEqual([
      ["action.healed", "structural-diff"],
      ["heal.accepted", "structural-diff"],
    ]);
    const score = heals[0]?.heal_score ?? 0;
    console.log(`[PH1-T04 fixture] redesigned page healed by structural diff, score ${score}`);
    expect(score).toBeGreaterThanOrEqual(0.55);
    expect(fixture.submissions.at(-1)).toMatchObject({ invoiceNumber: "INV-REDESIGN", amount: "42.00" });
    expect(readFileSync(lockPath(), "utf8")).toBe(before);
  }, 60_000);

  it("never heals a removed field onto another one", async () => {
    const { outcome, heals } = await run("removed", "INV-GONE");
    expect(outcome.status).toBe("failed");
    expect(heals).toEqual([]);
    expect(fixture.submissions.some((s) => s.invoiceNumber === "INV-GONE")).toBe(false);
  }, 60_000);

  it("in update mode, writes an accepted heal to the working copy", async () => {
    const { outcome } = await run("renamed-id", "INV-UPDATE", "status", true);
    expect(outcome.status).toBe("completed");
    const lock = parseLockfile(readFileSync(lockPath(), "utf8"));
    expect(lock.entries["submit-invoice / invoice-number"]).toMatchObject({ automationId: "invoice-no" });
    expect(existsSync(lockPath())).toBe(true);
  }, 60_000);
});
