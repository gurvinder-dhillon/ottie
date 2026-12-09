import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { definePlugin, defineService } from "@ottie-ai/protocol";
import type { ActionRequest, ActionResult, SnapshotResult, TargetDescriptor, UiNode } from "@ottie-ai/protocol";
import { Journal } from "@ottie-ai/journal";
import {
  InputValidationError,
  NotInWorkflowError,
  createRuntime,
  desktop,
  flowContext,
  journalExecutorPlugin,
  secret,
  stepContext,
  step,
  web,
  workflow,
  z,
} from "./index.js";
import type { WebPage } from "./index.js";

// #228: function-style steps and workflows, found through AsyncLocalStorage, on the journal executor with in-memory
// drivers. ADR-004 semantics come from ctx.step, so these tests check the wiring, not the journal again.

const SECRET = "pin-2280-not-for-logs";

class FakeApp {
  invoice = "";
  pin = "";
  submissions: Array<{ invoice: string; pin: string }> = [];
  opened = 0;
  closed = 0;
}

function fakeDriver(id: string, app: FakeApp, resolveSecret: (name: string) => Promise<string>) {
  const states = { enabled: true, visible: true, focused: false };
  const open = async (): Promise<TargetDescriptor> => ({ id: `${id}-${++app.opened}`, kind: "custom", appName: id });
  const close = async () => {
    app.closed++;
  };
  return {
    id,
    capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
    canHandle: () => 0,
    listTargets: async () => [],
    openPage: open,
    closePage: close,
    navigate: async () => {},
    launchApp: open,
    closeApp: close,
    snapshot: async (): Promise<SnapshotResult> => {
      const children: UiNode[] = [
        { ref: "@invoice", role: "textbox", name: "Invoice", value: app.invoice, states, hasChildren: false },
        { ref: "@pin", role: "textbox", name: "PIN", states, hasChildren: false },
        { ref: "@submit", role: "button", name: "Submit", states, hasChildren: false },
      ];
      return { snapshotId: "s", root: { ref: "@root", role: "window", name: id, states, hasChildren: true, children } };
    },
    perform: async (_target: string, ref: string, action: ActionRequest): Promise<ActionResult> => {
      if (action.kind === "fill") {
        const value = typeof action.value === "string" ? action.value : await resolveSecret(action.value.$secret);
        if (ref === "@invoice") app.invoice = value;
        else app.pin = value;
        return { ok: true };
      }
      if (action.kind === "click") {
        app.submissions.push({ invoice: app.invoice, pin: app.pin });
        return { ok: true };
      }
      return { ok: false, error: { code: "UNSUPPORTED_ACTION", message: action.kind, retryable: false } };
    },
  };
}

const dirs: string[] = [];
const kernels: OttieKernel[] = [];
afterEach(async () => {
  while (kernels.length) await kernels.pop()?.dispose();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tw-steps-"));
  dirs.push(dir);
  const kernel = new OttieKernel();
  kernels.push(kernel);
  await kernel.registerPlugin(
    definePlugin({
      id: "test-secrets",
      provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
    }),
  );
  const resolver = kernel.createDriverSecretResolver();
  const portal = new FakeApp();
  const erp = new FakeApp();
  await kernel.registerPlugin(
    definePlugin({
      id: "fake-web",
      provides: { driver: fakeDriver("playwright", portal, (n) => resolver.resolve(n)) },
    }),
  );
  await kernel.registerPlugin(
    definePlugin({
      id: "fake-desktop",
      provides: { driver: fakeDriver("provider-agent-desktop", erp, (n) => resolver.resolve(n)) },
    }),
  );
  const db = join(dir, "journal.db");
  await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
  return { kernel, runtime: createRuntime({ kernel }), portal, erp, db };
}

const journalContains = (db: string, text: string) =>
  ["", "-wal", "-shm"].some((suffix) => existsSync(db + suffix) && readFileSync(db + suffix).includes(text));

// The flow from sdk.test.ts, in the function style: named steps, no ctx.
const submitInvoice = step(
  "submit-invoice",
  async (page: WebPage, invoice: string) => {
    await page.locator("role=textbox[name='Invoice']").fill(invoice);
    await page.locator("role=textbox[name='PIN']").fill(secret("PORTAL_PIN"));
    await page.locator("role=button[name='Submit']").click();
    return { submitted: invoice };
  },
  { postCondition: (result, _page, invoice) => result.submitted === invoice },
);

const postToErp = step(
  "post-to-erp",
  async (invoice: string) => {
    const erp = await desktop.launch("AcmeERP");
    await erp.locator("role=textbox[name='Invoice']").fill(invoice);
    await erp.locator("role=button[name='Submit']").click();
    return `posted ${invoice}`;
  },
  { idempotencyKey: (invoice) => `erp-${invoice}` },
);

const invoiceFlow = workflow("finance.submit-invoice", async (input: { invoice: string; portal: string }) => {
  const page = await web.open(input.portal);
  await submitInvoice(page, input.invoice);
  const status = await postToErp(input.invoice);
  return { invoice: input.invoice, status };
});

describe("function-style steps and workflows (#228)", () => {
  it("runs a flow with no ctx: web.open, desktop.launch and secret() find the run, and a rerun replays", async () => {
    const { runtime, portal, erp, db } = await setup();
    const input = { invoice: "INV-1", portal: "https://portal.test/" };
    const first = await runtime.run(invoiceFlow, input, { runId: "fn-1" });
    expect(first).toEqual({
      status: "completed",
      runId: "fn-1",
      result: { invoice: "INV-1", status: "posted INV-1" },
      resumed: false,
    });
    expect(portal.submissions).toEqual([{ invoice: "INV-1", pin: SECRET }]);
    expect(erp.submissions).toEqual([{ invoice: "INV-1", pin: "" }]);
    expect([portal.opened, portal.closed, erp.opened, erp.closed]).toEqual([1, 1, 1, 1]); // closed when the run ends

    expect(await runtime.run(invoiceFlow, input, { runId: "fn-1" })).toMatchObject({ status: "completed" });
    expect([portal.submissions.length, erp.submissions.length]).toEqual([1, 1]);
    const j = new Journal(db);
    expect(j.steps("fn-1").map((s) => [s.name, s.status])).toEqual([
      ["$input", "done"],
      ["submit-invoice", "done"],
      ["post-to-erp", "done"],
    ]);
    j.close();
    expect(journalContains(db, SECRET)).toBe(false);
  });

  it("a step called outside a workflow throws an error naming the step", async () => {
    await expect(postToErp("INV-1")).rejects.toBeInstanceOf(NotInWorkflowError);
    await expect(postToErp("INV-1")).rejects.toThrow(/^step "post-to-erp" was called outside a running workflow/);
    expect(() => flowContext()).toThrow(/flowContext\(\) was called outside a running workflow/);
    expect(postToErp.stepName).toBe("post-to-erp");
  });

  it("passes the step's arguments to check, idempotencyKey and postCondition, and keeps retry: never", async () => {
    const { runtime } = await setup();
    const seen: unknown[] = [];
    let crash = true;
    const keyed = step("keyed", (n: number) => (seen.push(["key", stepContext().idempotencyKey]), n), {
      idempotencyKey: (n) => `k-${n}`,
    });
    const checked = step(
      "checked",
      (n: number) => {
        if (crash) throw new Error("crash");
        return n;
      },
      { check: (n) => (seen.push(["check", n]), n * 10) },
    );
    const never = step(
      "never",
      (n: number) => {
        if (crash) throw new Error("crash");
        return n;
      },
      { retry: "never", check: () => 0 },
    );
    const posted = step("posted", (n: number) => n + 1, {
      postCondition: (result, n) => (seen.push(["post", result, n]), true),
    });
    const flow = workflow("t.options", async (n: number) => {
      await keyed(n);
      await posted(n);
      await checked(n);
      return never(n);
    });
    expect(await runtime.run(flow, 7, { runId: "o" })).toMatchObject({ status: "failed", step: "checked" });
    expect(await runtime.run(flow, 7, { runId: "o" })).toMatchObject({ status: "failed", step: "never" });
    crash = false;
    expect(await runtime.run(flow, 7, { runId: "o" })).toMatchObject({
      status: "paused",
      step: "never",
      reason: expect.stringMatching(/retry: 'never'/),
    });
    expect(seen).toEqual([
      ["key", "k-7"],
      ["post", 8, 7],
      ["check", 7],
    ]);
  });

  it("a step called twice needs a key; with one, each call is its own journaled step", async () => {
    const { runtime, db } = await setup();
    const once = step("pay", (invoice: string) => `paid ${invoice}`, { idempotencyKey: (i) => i });
    const twice = workflow("t.twice", async () => [await once("A"), await once("B")]);
    expect(await runtime.run(twice, null, { runId: "twice" })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/step "pay" was called twice in one run\. Give it a key/),
    });

    const keyedPay = step("pay", (invoice: string) => `paid ${invoice}`, {
      idempotencyKey: (i) => i,
      key: (invoice) => invoice,
    });
    const loop = workflow("t.loop", async (invoices: string[]) => {
      const out: string[] = [];
      for (const invoice of invoices) out.push(await keyedPay(invoice));
      return out;
    });
    expect(await runtime.run(loop, ["A", "B"], { runId: "loop" })).toMatchObject({
      status: "completed",
      result: ["paid A", "paid B"],
    });
    const j = new Journal(db);
    expect(j.steps("loop").map((s) => s.name)).toEqual(["$input", "pay:A", "pay:B"]);
    j.close();
  });

  it("workflow(id, fn) defaults version and input; an input schema is still validated", async () => {
    const { runtime } = await setup();
    const plain = workflow("t.plain", async () => "ok");
    expect([plain.id, plain.version, plain.description]).toEqual(["t.plain", "0.0.0", undefined]);
    expect(await runtime.run(plain, undefined, { runId: "plain" })).toMatchObject({ status: "completed" });

    const typed = workflow("t.typed", async ({ n }) => n * 2, {
      version: "2.1.0",
      description: "Doubles n.",
      input: z.object({ n: z.number().default(4) }),
    });
    expect([typed.version, typed.description]).toEqual(["2.1.0", "Doubles n."]);
    expect(await runtime.run(typed, {}, { runId: "typed" })).toMatchObject({ status: "completed", result: 8 });
    await expect(runtime.run(typed, { n: "x" } as never, { runId: "bad" })).rejects.toBeInstanceOf(
      InputValidationError,
    );
    expect(() => workflow("Not An Id", async () => 1)).toThrow(/must be lowercase words/);
    expect(() => step("$input", () => 1)).toThrow(/reserved/);
  });

  it("today's workflow({ run(ctx) }) can call function-style steps, so flows can move one step at a time", async () => {
    const { runtime, portal } = await setup();
    const mixed = workflow({
      id: "t.mixed",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        const page = await ctx.web.open("https://portal.test/");
        await submitInvoice(page, input.invoice);
        return ctx.step("after", () => flowContext().runId);
      },
    });
    expect(await runtime.run(mixed, { invoice: "INV-M" }, { runId: "mixed" })).toMatchObject({
      status: "completed",
      result: "mixed",
    });
    expect(portal.submissions).toEqual([{ invoice: "INV-M", pin: SECRET }]);
  });

  it("inside a workflow, web.open and desktop.launch refuse library-only options", async () => {
    const { runtime } = await setup();
    const flow = workflow("t.library-options", async () => {
      await web.open("https://portal.test/", { headless: false });
      return true;
    });
    expect(await runtime.run(flow, null, { runId: "lib" })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/web\.open inside a workflow uses the runtime's driver and secrets; headless/),
    });
  });

  it("keeps each run's context apart when two runs interleave", async () => {
    const { runtime } = await setup();
    const whoAmI = step("who", async () => {
      await new Promise((r) => setTimeout(r, 5));
      return flowContext().runId;
    });
    const flow = workflow("t.parallel", async () => whoAmI());
    const [a, b] = await Promise.all([
      runtime.run(flow, null, { runId: "run-a" }),
      runtime.run(flow, null, { runId: "run-b" }),
    ]);
    expect([a, b]).toMatchObject([{ result: "run-a" }, { result: "run-b" }]);
  });
});
