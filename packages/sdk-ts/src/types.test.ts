import { describe, expectTypeOf, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { createRuntime, workflow, z } from "./index.js";
import type { FlowContext, Json, Locator, RunOutcome, SecretRef, StepContext, WebPage } from "./index.js";

// PH0-T16 type-level tests. `pnpm typecheck` compiles this file, so each @ts-expect-error must stay an error;
// expectTypeOf assertions fail the compile if an inferred type drifts.

const flow = workflow({
  id: "types.example",
  input: z.object({ invoice: z.string(), amount: z.number().default(0), tags: z.array(z.string()).optional() }),
  async run(ctx, input) {
    expectTypeOf(input).toEqualTypeOf<{ invoice: string; amount: number; tags?: string[] | undefined }>();
    expectTypeOf(ctx).toEqualTypeOf<FlowContext>();

    const n = await ctx.step("count", () => 42);
    expectTypeOf(n).toEqualTypeOf<number>();
    const obj = await ctx.step("obj", async (s) => {
      expectTypeOf(s).toEqualTypeOf<StepContext>();
      return { ok: true, items: ["a"] };
    });
    expectTypeOf(obj).toEqualTypeOf<{ ok: boolean; items: string[] }>();

    // postCondition and check see the step's result type.
    await ctx.step("typed-options", () => "x", {
      postCondition: (result) => {
        expectTypeOf(result).toEqualTypeOf<string>();
        return true;
      },
      check: () => "already" as string | undefined,
      idempotencyKey: "k",
      retry: "never",
    });

    // @ts-expect-error a step result must be JSON: a Date is not journalable
    await ctx.step("date", () => new Date());
    // @ts-expect-error a step result must be JSON: functions are not journalable
    await ctx.step("fn", () => () => 1);
    // @ts-expect-error retry only accepts "never"
    await ctx.step("retry", () => 1, { retry: "always" });

    const page = await ctx.web.open("https://example.test");
    expectTypeOf(page).toEqualTypeOf<WebPage>();
    expectTypeOf(page.locator("role=button")).toEqualTypeOf<Locator>();
    expectTypeOf(page.locator("x").click()).toEqualTypeOf<Promise<void>>();
    expectTypeOf(ctx.secrets.ref("PIN")).toEqualTypeOf<SecretRef>();
    await page.locator("role=textbox").fill(ctx.secrets.ref("PIN")); // secrets are accepted where text is
    // @ts-expect-error fill takes text or a secret reference, not a number
    await page.locator("role=textbox").fill(42);

    return { invoice: input.invoice, total: input.amount };
  },
});

describe("types", () => {
  it("infers input and output types from the workflow definition", () => {
    // Compiled, never called: these lines are type assertions, not a run.
    function typeOnly() {
      const runtime = createRuntime({ kernel: new TaskwrightKernel() });
      // z.input: `amount` has a default, so it is optional for the caller.
      expectTypeOf(runtime.run(flow, { invoice: "INV-1" }, { runId: "r" })).toEqualTypeOf<
        Promise<RunOutcome<{ invoice: string; total: number }>>
      >();
      // @ts-expect-error invoice must be a string
      void runtime.run(flow, { invoice: 1 }, { runId: "r" });
      // @ts-expect-error a runId is required
      void runtime.run(flow, { invoice: "x" }, {});

      workflow({
        id: "types.bad-output",
        input: z.object({}),
        // @ts-expect-error a workflow's result must be JSON
        run: async () => new Map<string, number>(),
      });
    }
    expectTypeOf(typeOnly).toBeFunction();
    expectTypeOf<Json>().toMatchTypeOf<unknown>();
  });
});
