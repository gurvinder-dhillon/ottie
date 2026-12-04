import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pending, report } from "./exit.js";
import { MUTATIONS, runInvoice, startWebFixture, tempDir } from "./healing.js";
import type { WebFixture } from "./healing.js";
import { KERNEL_BIN, onPath, pythonSdkAvailable, runPythonFlow } from "./python.js";
import type { PythonResult } from "./python.js";

// E2: mutated fixture UIs are recovered by healing rungs 1-2 with post-conditions passing, in both SDKs.

let fixture: WebFixture;
const work = tempDir();
/** Each variant's TypeScript result, for the parity check against the Python SDK. */
const tsResults = new Map<string, { status: string; strategy: string | undefined }>();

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
      tsResults.set(m.variant, { status: outcome.status, strategy });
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
        const error = outcome.status === "failed" ? outcome.error : "";
        const ok =
          outcome.status !== "completed" &&
          !types.includes("action.healed") &&
          !fixture.submissions.some((s) => s.invoiceNumber === runId) &&
          // The run must fail on the broken selector itself, not on something unrelated (a page that never loaded).
          error.includes("id=invoice-number");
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

describe("E2 healing: mutated fixture UIs (Python SDK), and parity with TypeScript", () => {
  let results: Map<string, PythonResult> | undefined;
  let unavailable: string | undefined;

  beforeAll(async () => {
    expect(pythonSdkAvailable(), "python/taskwright is missing").toBe(true); // part of the repository since PH1-T01
    if (!existsSync(KERNEL_BIN)) unavailable = `the kernel is not built (${KERNEL_BIN})`;
    else if (!onPath("uv")) unavailable = "uv is not installed (the Python SDK runs with uv)";
    else results = await runPythonFlow(fixture.url, MUTATIONS.map((m) => m.variant));
  }, 300_000);

  for (const m of MUTATIONS) {
    it(`py: ${m.variant}, the same as the TypeScript SDK`, (ctx) => {
      if (!results) {
        pending(ctx, "E2", `py/web/${m.variant}`, unavailable ?? "not run");
        return;
      }
      const py = results.get(m.variant);
      const ts = tsResults.get(m.variant);
      const runId = `py-exit-${m.variant}`;
      const submitted = fixture.submissions.filter((s) => s.invoiceNumber === runId && s.amount === "42.00").length;
      const ok =
        py !== undefined &&
        (m.expect === "healed"
          ? py.completed && py.heals.includes("heal.accepted") && submitted === 1
          : !py.completed &&
            !py.heals.includes("action.healed") &&
            submitted === 0 &&
            // The run must fail on the broken selector itself, not on something unrelated (a page that never loaded).
            (py.error ?? "").includes("id=invoice-number")) &&
        // Parity: the same outcome and the same heal strategy as the TypeScript SDK on the same mutation.
        ts !== undefined &&
        py.status === ts.status &&
        (py.strategy ?? undefined) === ts.strategy;
      report({
        criterion: "E2",
        check: `py/web/${m.variant}`,
        status: ok ? "pass" : "fail",
        detail:
          `${py?.status}, ${py?.heals.join(" > ") || "no heal"}${py?.strategy ? ` (${py.strategy})` : ""}` +
          `${py?.error ? ` [${py.error.slice(0, 160)}]` : ""}; TypeScript: ${ts?.status}${ts?.strategy ? ` (${ts.strategy})` : ""}`,
      });
      expect(ok).toBe(true);
    });
  }
});
