import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pending, report } from "./exit.js";
import { MUTATIONS, runInvoice, startWebFixture, tempDir } from "./healing.js";
import type { WebFixture } from "./healing.js";
import { pythonSdkAvailable } from "./python.js";

// E2: mutated fixture UIs are recovered by healing rungs 1-2 with post-conditions passing, in both SDKs.

let fixture: WebFixture;
const work = tempDir();

beforeAll(async () => {
  fixture = await startWebFixture();
});
afterAll(async () => {
  await fixture?.close();
  work.done();
});

describe("E2 healing: mutated fixture UIs (TypeScript SDK)", () => {
  it("records the lockfile on the original page", async () => {
    const { outcome } = await runInvoice(work.dir, fixture.url, "exit-record", true);
    expect(outcome.status).toBe("completed");
  });

  for (const m of MUTATIONS) {
    it(`${m.variant}: ${m.expect === "healed" ? `recovered by rung ${m.rung}, post-condition passing` : "never healed onto another element"}`, async () => {
      const runId = `exit-${m.variant}`;
      const { outcome, heals } = await runInvoice(work.dir, `${fixture.url}?variant=${m.variant}`, runId);
      const types = heals.map((e) => e.type);
      const strategy = heals.find((e) => e.type === "heal.accepted")?.heal_strategy;
      if (m.expect === "healed") {
        const ok =
          outcome.status === "completed" &&
          types.includes("heal.accepted") &&
          !types.includes("heal.rejected") &&
          (m.rung === 2 ? strategy === "structural-diff" : strategy !== "structural-diff") &&
          fixture.submissions.filter((s) => s.invoiceNumber === runId && s.amount === "42.00").length === 1;
        report({
          criterion: "E2",
          check: `ts/web/${m.variant}`,
          status: ok ? "pass" : "fail",
          detail: `${outcome.status}, ${types.join(" > ") || "no heal"}${strategy ? ` (${strategy})` : ""}`,
        });
        expect(ok).toBe(true);
      } else {
        const ok =
          outcome.status !== "completed" &&
          !types.includes("action.healed") &&
          !fixture.submissions.some((s) => s.invoiceNumber === runId);
        report({
          criterion: "E2",
          check: `ts/web/${m.variant}`,
          status: ok ? "pass" : "fail",
          detail: `${outcome.status}, ${types.join(" > ") || "no heal (as required)"}`,
        });
        expect(ok).toBe(true);
      }
    });
  }
});

describe("E2 healing: mutated fixture UIs (Python SDK)", () => {
  it("the same mutations, through the Python SDK", (ctx) => {
    if (!pythonSdkAvailable()) {
      pending(ctx, "E2", "py/web/mutations", "the Python SDK does not exist yet (PH1-T01, #49)");
      return;
    }
    // When PH1-T01 lands, this runs examples/phase1-exit/python/test_healing.py against the same fixture.
    pending(ctx, "E2", "py/web/mutations", "the Python SDK exists, but its healing exit test is not written yet");
  });
});
