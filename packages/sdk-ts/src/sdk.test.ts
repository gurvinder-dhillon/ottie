import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { definePlugin, defineService } from "@ottie-ai/protocol";
import type { ActionRequest, ActionResult, SnapshotResult, TargetDescriptor, UiNode } from "@ottie-ai/protocol";
import { getExecutor } from "@ottie-ai/journal";

/** Scans the journal's database and its WAL files (recent writes live in journal.db-wal). */
function journalContains(db: string, text: string): boolean {
  return ["", "-wal", "-shm"].some((suffix) => existsSync(db + suffix) && readFileSync(db + suffix).includes(text));
}
import {
  ActionFailedError,
  DriverUnavailableError,
  InputValidationError,
  createRuntime,
  journalExecutorPlugin,
  newRunId,
  workflow,
  z,
} from "./index.js";

// PH0-T16: the public TypeScript SDK, run end to end on the journal executor with in-memory drivers.

const SECRET = "pin-7741-not-for-logs";

/** An in-memory invoice portal (web) or ERP (desktop), driven through the DriverProvider contract. */
class FakeApp {
  invoice = "";
  pin = "";
  submissions: Array<{ invoice: string; pin: string }> = [];
  generation = 0;
  opened = 0;
  closed = 0;
}

function fakeDriver(id: string, app: FakeApp, resolveSecret: (name: string) => Promise<string>) {
  const states = { enabled: true, visible: true, focused: false };
  const ref = (name: string) => `@${app.generation}:${name}`;
  const targets = new Set<string>();
  const open = async (): Promise<TargetDescriptor> => {
    app.opened++;
    const target: TargetDescriptor = { id: `${id}-${app.opened}`, kind: "custom", appName: id };
    targets.add(target.id);
    return target;
  };
  const close = async (targetId: string) => {
    if (targets.delete(targetId)) app.closed++;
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
        { ref: ref("invoice"), role: "textbox", name: "Invoice", value: app.invoice, states, hasChildren: false },
        { ref: ref("pin"), role: "textbox", name: "PIN", states, hasChildren: false },
        { ref: ref("submit"), role: "button", name: "Submit", states, hasChildren: false },
        {
          ref: ref("status"),
          role: "text",
          name: "Status",
          value: `${app.submissions.length} submitted`,
          states,
          hasChildren: false,
        },
      ];
      return {
        snapshotId: `s-${app.generation}`,
        root: { ref: ref("root"), role: "window", name: id, states, hasChildren: true, children },
      };
    },
    perform: async (_target: string, nodeRef: string, action: ActionRequest): Promise<ActionResult> => {
      const element = nodeRef.split(":")[1];
      if (action.kind === "fill") {
        const value = typeof action.value === "string" ? action.value : await resolveSecret(action.value.$secret);
        if (element === "invoice") app.invoice = value;
        else if (element === "pin") app.pin = value;
        return { ok: true };
      }
      if (action.kind === "click" && element === "submit") {
        app.submissions.push({ invoice: app.invoice, pin: app.pin });
        app.generation++;
        return { ok: true };
      }
      if (action.kind === "read") return { ok: true, value: `${app.submissions.length} submitted` };
      return {
        ok: false,
        error: { code: "UNSUPPORTED_ACTION", message: `${action.kind} on ${element}`, retryable: false },
      };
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
  const dir = mkdtempSync(join(tmpdir(), "tw-sdk-"));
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
  const web = new FakeApp();
  const desktop = new FakeApp();
  await kernel.registerPlugin(
    definePlugin({ id: "fake-web", provides: { driver: fakeDriver("playwright", web, (n) => resolver.resolve(n)) } }),
  );
  await kernel.registerPlugin(
    definePlugin({
      id: "fake-desktop",
      provides: { driver: fakeDriver("provider-agent-desktop", desktop, (n) => resolver.resolve(n)) },
    }),
  );
  const db = join(dir, "journal.db");
  await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
  return { kernel, runtime: createRuntime({ kernel }), web, desktop, db };
}

const submitInvoice = workflow({
  id: "finance.submit-invoice",
  input: z.object({ invoice: z.string().min(1), portal: z.string().url() }),
  async run(ctx, input) {
    const portal = await ctx.web.open(input.portal);
    await ctx.step(
      "submit-invoice",
      async () => {
        await portal.locator("role=textbox[name='Invoice']").fill(input.invoice);
        await portal.locator("role=textbox[name='PIN']").fill(ctx.secrets.ref("PORTAL_PIN"));
        await portal.locator("role=button[name='Submit']").click();
        return { submitted: input.invoice };
      },
      { postCondition: async () => (await portal.locator("role=text[name='Status']").read("value")) !== "0 submitted" },
    );
    const erp = await ctx.desktop.launch("AcmeERP");
    const status = await ctx.step(
      "post-to-erp",
      async () => {
        await erp.locator("role=textbox[name='Invoice']").fill(input.invoice);
        await erp.locator("role=button[name='Submit']").click();
        return String(await erp.locator("role=text[name='Status']").read());
      },
      { idempotencyKey: `erp-${input.invoice}` },
    );
    return { invoice: input.invoice, status };
  },
});

describe("@ottie-ai/sdk", () => {
  it("runs a typed flow across web and desktop, and a second run replays without acting again", async () => {
    const { runtime, web, desktop, db } = await setup();
    const input = { invoice: "INV-1", portal: "https://portal.test/invoices" };
    const first = await runtime.run(submitInvoice, input, { runId: "inv-1" });
    expect(first).toEqual({
      status: "completed",
      runId: "inv-1",
      result: { invoice: "INV-1", status: "1 submitted" },
      resumed: false,
    });
    expect(web.submissions).toEqual([{ invoice: "INV-1", pin: SECRET }]);
    expect(desktop.submissions).toEqual([{ invoice: "INV-1", pin: "" }]);
    // Every page and app the flow opened is closed when the run ends.
    expect([web.opened, web.closed, desktop.opened, desktop.closed]).toEqual([1, 1, 1, 1]);

    const again = await runtime.run(submitInvoice, input, { runId: "inv-1" });
    expect(again).toMatchObject({ status: "completed", resumed: true });
    expect(web.submissions).toHaveLength(1);
    expect(desktop.submissions).toHaveLength(1);
    // The secret reached the driver but is in no journaled result.
    expect(journalContains(db, SECRET)).toBe(false);
  });

  it("launches with another desktop driver by id, passing it the driver's own options (PH2-T11)", async () => {
    const { runtime, kernel, desktop } = await setup();
    const java = new FakeApp();
    const base = fakeDriver("provider-java", java, async () => SECRET);
    const open = base.launchApp;
    const seen: Array<[string, Record<string, unknown> | undefined]> = [];
    const launchApp = (app: string, options?: Record<string, unknown>) => (seen.push([app, options]), open());
    await kernel.registerPlugin(
      definePlugin({ id: "fake-java", provides: { driver: Object.assign(base, { launchApp }) } }),
    );
    const flow = workflow({
      id: "java.launch",
      input: z.object({}),
      async run(ctx) {
        const app = await ctx.desktop.launch("/apps/billing.jar", {
          args: ["--demo"],
          driverId: "provider-java",
          driverOptions: { javaHome: "/jdk8", jvmArgs: ["-Xmx256m"] },
        });
        await ctx.step("fill", async () => {
          await app.locator("role=textbox[name='Invoice']").fill("INV-J");
          return true;
        });
        return "done";
      },
    });
    expect(await runtime.run(flow, {}, { runId: "java-1" })).toMatchObject({ status: "completed" });
    expect(seen).toEqual([["/apps/billing.jar", { javaHome: "/jdk8", jvmArgs: ["-Xmx256m"], args: ["--demo"] }]]);
    expect(java.invoice).toBe("INV-J");
    expect([java.opened, java.closed, desktop.opened]).toEqual([1, 1, 0]);
  });

  it("validates the input before anything is journaled", async () => {
    const { runtime, kernel } = await setup();
    const bad = runtime.run(submitInvoice, { invoice: "", portal: "not a url" }, { runId: "bad" });
    await expect(bad).rejects.toBeInstanceOf(InputValidationError);
    await expect(bad).rejects.toThrow(/invoice: .*; portal: /);
    expect(await getExecutor(kernel.services).getRun("bad")).toBeUndefined();
  });

  it("refuses to resume a run with a different input", async () => {
    const { runtime } = await setup();
    await runtime.run(submitInvoice, { invoice: "INV-1", portal: "https://portal.test/" }, { runId: "r" });
    const resumed = await runtime.run(
      submitInvoice,
      { invoice: "INV-2", portal: "https://portal.test/" },
      { runId: "r" },
    );
    expect(resumed).toMatchObject({ status: "completed", resumed: true }); // a completed run stays completed
    const fresh = workflow({
      id: "t.input",
      input: z.object({ n: z.number() }),
      async run(ctx, { n }) {
        await ctx.step("fail-once", () => {
          throw new Error(`boom ${n}`);
        });
        return n;
      },
    });
    expect(await runtime.run(fresh, { n: 1 }, { runId: "m" })).toMatchObject({ status: "failed" });
    expect(await runtime.run(fresh, { n: 2 }, { runId: "m" })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/started with a different input/),
    });
  });

  it("a false postCondition fails the step without journaling it, so the resume pauses instead of repeating", async () => {
    const { runtime, web } = await setup();
    let verified = false;
    const flow = workflow({
      id: "t.post-condition",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        return ctx.step(
          "submit",
          async () => {
            await page.locator("role=button[name='Submit']").click();
            return "clicked";
          },
          { postCondition: () => verified },
        );
      },
    });
    expect(await runtime.run(flow, {}, { runId: "p" })).toMatchObject({
      status: "failed",
      step: "submit",
      error: 'postCondition of step "submit" is false after the step ran',
    });
    verified = true;
    expect(await runtime.run(flow, {}, { runId: "p" })).toMatchObject({ status: "paused", step: "submit" });
    expect(web.submissions).toHaveLength(1);
  });

  it("passes check, idempotencyKey and retry through to the executor", async () => {
    const { runtime } = await setup();
    const keys: Array<string | undefined> = [];
    let crash = true;
    const flow = workflow({
      id: "t.options",
      input: z.object({}),
      async run(ctx) {
        await ctx.step("keyed", (s) => (keys.push(s.idempotencyKey), true), { idempotencyKey: "k-1" });
        await ctx.step(
          "checked",
          () => {
            if (crash) throw new Error("crash");
            return "ran";
          },
          { check: () => "already-done" },
        );
        return ctx.step(
          "never",
          () => {
            if (crash) throw new Error("crash");
            return "ran";
          },
          { retry: "never", check: () => "would-skip" },
        );
      },
    });
    expect(await runtime.run(flow, {}, { runId: "o" })).toMatchObject({ status: "failed", step: "checked" });
    expect(await runtime.run(flow, {}, { runId: "o" })).toMatchObject({ status: "failed", step: "never" });
    crash = false;
    expect(await runtime.run(flow, {}, { runId: "o" })).toMatchObject({
      status: "paused",
      step: "never",
      reason: expect.stringMatching(/retry: 'never'/),
    });
    expect(keys).toEqual(["k-1"]);
  });

  it("throws when an action fails, with any secret masked, and still closes what it opened", async () => {
    const { runtime, kernel, web, db } = await setup();
    await kernel.createDriverSecretResolver().resolve("PORTAL_PIN"); // registers the value with the masker
    const flow = workflow({
      id: "t.action-fails",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        await ctx.step("missing", async () => {
          await page.locator(`role=button[name='${SECRET}']`).click({ timeoutMs: 50 });
          return null;
        });
        return null;
      },
    });
    const outcome = await runtime.run(flow, {}, { runId: "a" });
    expect(outcome).toMatchObject({ status: "failed", step: "missing" });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(outcome).toMatchObject({ error: expect.stringContaining("[REDACTED]") });
    expect(journalContains(db, SECRET)).toBe(false); // nor in the journal's recorded error
    expect(web.closed).toBe(web.opened);

    const err = new ActionFailedError("x", "click", { code: "TIMEOUT", message: SECRET, retryable: true }, (t) =>
      kernel.masker.maskString(t),
    );
    expect(err.message).not.toContain(SECRET);
    expect(err.code).toBe("TIMEOUT");
  });

  it("throws ActionFailedError when the driver reports a failed action, so the flow cannot carry on", async () => {
    const { runtime } = await setup();
    let afterHover = false;
    const flow = workflow({
      id: "t.driver-fails",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        await ctx.step("hover", async () => {
          await page.locator("role=button[name='Submit']").hover(); // the fake driver does not support hover
          afterHover = true;
          return null;
        });
        return null;
      },
    });
    expect(await runtime.run(flow, {}, { runId: "h" })).toMatchObject({
      status: "failed",
      step: "hover",
      error: expect.stringMatching(/hover on "role=button\[name='Submit'\]" failed: UNSUPPORTED_ACTION/),
    });
    expect(afterHover).toBe(false);
  });

  it("masks a secret value in any error thrown inside a step before the journal records it", async () => {
    const { runtime, kernel, db } = await setup();
    await kernel.createDriverSecretResolver().resolve("PORTAL_PIN");
    const flow = workflow({
      id: "t.library-echoes-secret",
      input: z.object({}),
      async run(ctx) {
        return ctx.step("call-erp", () => {
          // A third-party library that echoes what it was given in its error message.
          throw new Error(`ERP rejected the login with pin ${SECRET}`);
        });
      },
    });
    const outcome = await runtime.run(flow, {}, { runId: "e" });
    expect(outcome).toMatchObject({ status: "failed", error: "ERP rejected the login with pin [REDACTED]" });
    expect(journalContains(db, SECRET)).toBe(false);
  });

  it("records the run identity: project, environment, flow version, trigger and worker (ADR-007)", async () => {
    const { kernel } = await setup();
    const runtime = createRuntime({
      kernel,
      project: "acme-finance",
      environment: "staging",
      worker: { id: "w-1", host: "build-host" },
    });
    const versioned = workflow({
      id: "t.identity",
      version: "2.1.0",
      input: z.object({}),
      run: (ctx) => ctx.step("only", () => "ok", { readOnly: true }),
    });
    await runtime.run(versioned, {}, { runId: "id-1", trigger: { kind: "schedule", id: "nightly" } });
    const executor = getExecutor(kernel.services);
    expect((await executor.getRun("id-1"))?.identity).toEqual({
      project: "acme-finance",
      environment: "staging",
      flow: { id: "t.identity", version: "2.1.0" },
      trigger: { kind: "schedule", id: "nightly" },
      worker: { id: "w-1", host: "build-host" },
    });
    expect((await executor.events("id-1")).every((e) => e.environment === "staging")).toBe(true);

    // Defaults: project "default", environment "dev", trigger "sdk", this host and process.
    await createRuntime({ kernel }).run(versioned, {}, { runId: "id-2" });
    expect((await executor.getRun("id-2"))?.identity).toMatchObject({
      project: "default",
      environment: "dev",
      trigger: { kind: "sdk" },
      worker: { id: expect.stringMatching(/:\d+$/) },
    });
    expect((await executor.listRuns({ environment: "staging" })).map((r) => r.runId)).toEqual(["id-1"]);
    expect(newRunId()).toMatch(/^run_/);
  });

  it("masks a secret in a trigger id before it is journaled, and refuses an invalid project", async () => {
    const { kernel, runtime, db } = await setup();
    await kernel.createDriverSecretResolver().resolve("PORTAL_PIN"); // registers the value with the masker
    const flow = workflow({ id: "t.trigger", input: z.object({}), run: async () => null });
    await runtime.run(flow, {}, { runId: "tr", trigger: { kind: "webhook", id: `delivery?token=${SECRET}` } });
    expect((await getExecutor(kernel.services).getRun("tr"))?.identity?.trigger).toEqual({
      kind: "webhook",
      id: "delivery?token=[REDACTED]",
    });
    expect(journalContains(db, SECRET)).toBe(false);
    await expect(createRuntime({ kernel, project: "Acme Finance" }).run(flow, {}, { runId: "bad" })).rejects.toThrow(
      /lowercase/,
    );
    expect(await getExecutor(kernel.services).getRun("bad")).toBeUndefined();
  });

  it("textContent() returns an element's text from the snapshot, with no driver action", async () => {
    const { runtime, web } = await setup();
    const flow = workflow({
      id: "t.text-content",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        return ctx.step("read-status", () => page.locator("role=text[name='Status']").textContent(), {
          readOnly: true,
        });
      },
    });
    expect(await runtime.run(flow, {}, { runId: "tc" })).toMatchObject({ status: "completed", result: "0 submitted" });
    expect(web.submissions).toHaveLength(0);
  });

  it("page.playwright() explains when the web driver has no Playwright page", async () => {
    const { runtime } = await setup();
    const flow = workflow({
      id: "t.raw-missing",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        page.playwright();
        return null;
      },
    });
    expect(await runtime.run(flow, {}, { runId: "rm" })).toMatchObject({
      status: "failed",
      error: 'the "playwright" driver does not expose a Playwright page',
    });
  });

  it("explains a missing driver, a missing executor, reserved step names and bad workflow ids", async () => {
    const kernel = new OttieKernel();
    kernels.push(kernel);
    const flow = workflow({
      id: "t.no-driver",
      input: z.object({}),
      async run(ctx) {
        await ctx.web.open("https://x.test/");
        return null;
      },
    });
    await expect(createRuntime({ kernel }).run(flow, {}, { runId: "x" })).rejects.toThrow(/service "executor"/);

    const dir = mkdtempSync(join(tmpdir(), "tw-sdk-"));
    dirs.push(dir);
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "j.db") }));
    const outcome = await createRuntime({ kernel }).run(flow, {}, { runId: "x" });
    expect(outcome).toMatchObject({ status: "failed", error: expect.stringMatching(/needs the "playwright" driver/) });
    expect(new DriverUnavailableError("desktop", "d", "launchApp").message).toMatch(/provider-agent-desktop/);

    const reserved = workflow({
      id: "t.reserved",
      input: z.object({}),
      run: (ctx) => ctx.step("$input", () => 1),
    });
    expect(await createRuntime({ kernel }).run(reserved, {}, { runId: "y" })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/reserved/),
    });
    expect(() => workflow({ id: "Bad Id", input: z.object({}), run: async () => null })).toThrow(/lowercase/);
    expect(Object.isFrozen(flow)).toBe(true);
  });

  it("waitFor({ state, hasText, timeoutMs }) waits for element state/text and masks secrets on timeout (PH1-T27)", async () => {
    const { runtime, kernel } = await setup();
    await kernel.createDriverSecretResolver().resolve("PORTAL_PIN");
    const okFlow = workflow({
      id: "t.waitfor-ok",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        await page.locator("role=button[name='Submit']").click();
        await page
          .locator("role=text[name='Status']")
          .waitFor({ state: "visible", hasText: "1 submitted", timeoutMs: 500 });
        await page.locator("role=text[name='Nonexistent']").waitFor({ state: "detached", timeoutMs: 500 });
        return "ok";
      },
    });
    expect(await runtime.run(okFlow, {}, { runId: "wf-ok" })).toMatchObject({ status: "completed", result: "ok" });

    const timeoutFlow = workflow({
      id: "t.waitfor-timeout",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("https://portal.test/");
        await page
          .locator("role=text[name='Status']")
          .waitFor({ hasText: `Never ${SECRET}`, timeoutMs: 30, pollIntervalMs: 10 });
        return "unreachable";
      },
    });
    const outcome = await runtime.run(timeoutFlow, {}, { runId: "wf-to" });
    expect(outcome).toMatchObject({ status: "failed" });
    if (outcome.status === "failed") {
      expect(outcome.error).toContain("[REDACTED]");
      expect(outcome.error).not.toContain(SECRET);
    }
  });
});
