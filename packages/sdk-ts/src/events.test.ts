import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, RunEventSchema } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SnapshotResult,
  TargetDescriptor,
} from "@taskwright/protocol";
import { createRuntime, formatRunEventsJsonl, journalExecutorPlugin, workflow, z } from "./index.js";

const dirs: string[] = [];

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-sdk-events-"));
  dirs.push(dir);
  return join(dir, "journal.db");
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeWebDriver(secretResolver: (name: string) => Promise<string>): DriverProvider & {
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate(targetId: string, url: string): Promise<void>;
} {
  let invoice = "";
  let secretReceived = "";
  let status = "Ready";

  return {
    id: "playwright",
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: false,
    },
    canHandle: (t) => (t.kind === "web" ? 100 : 0),
    async listTargets() {
      return [{ id: "web-1", kind: "web", url: "http://fixture.local" }];
    },
    async openPage(url = "http://fixture.local") {
      return { id: "web-1", kind: "web", url };
    },
    async closePage() {},
    async navigate() {},
    async snapshot(): Promise<SnapshotResult> {
      return {
        snapshotId: "snap-1",
        root: {
          ref: "@s1:root",
          role: "window",
          name: "Invoice Portal",
          states: { enabled: true, visible: true, focused: true },
          hasChildren: true,
          children: [
            {
              ref: "@s1:invoice",
              role: "textbox",
              name: "Invoice Number",
              automationId: "invoice-number",
              value: invoice,
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
            {
              ref: "@s1:secret",
              role: "textbox",
              name: "API Secret",
              automationId: "api-secret",
              value: secretReceived ? "[REDACTED]" : "",
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
            {
              ref: "@s1:submit",
              role: "button",
              name: "Submit",
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
            {
              ref: "@s1:status",
              role: "text",
              name: "Status",
              automationId: "status",
              value: status,
              states: { enabled: true, visible: true, focused: false },
              hasChildren: false,
            },
          ],
        },
      };
    },
    async perform(_targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
      if (action.kind === "fill" && ref === "@s1:invoice" && typeof action.value === "string") {
        invoice = action.value;
        return { ok: true, durationMs: 3 };
      }
      if (action.kind === "fill" && ref === "@s1:secret") {
        secretReceived = typeof action.value === "string" ? action.value : await secretResolver(action.value.$secret);
        return { ok: true, durationMs: 4 };
      }
      if (action.kind === "click" && ref === "@s1:submit") {
        status = `Submitted ${invoice}`;
        return { ok: true, durationMs: 5 };
      }
      if (action.kind === "read" && ref === "@s1:status") {
        return { ok: true, value: status, durationMs: 2 };
      }
      return {
        ok: false,
        error: { code: "ELEMENT_NOT_ACTIONABLE", message: `Cannot ${action.kind} on ${ref}`, retryable: false },
        durationMs: 1,
      };
    },
  };
}

describe("@taskwright/sdk structured run events (PH0-T11)", () => {
  it("records run, step and action events with model_calls == 0 and zero secret leakage", async () => {
    const SECRET_VALUE = "tw-super-secret-token-778899";
    const kernel = new TaskwrightKernel();
    const secretStore = definePlugin({
      id: "test-secrets",
      provides: {
        secrets: {
          async resolve(name: string) {
            if (name === "API_KEY") return SECRET_VALUE;
            throw new Error(`Unknown secret ${name}`);
          },
        },
      },
    });
    const driverResolver = kernel.createDriverSecretResolver();
    const webPlugin = definePlugin({
      id: "playwright",
      provides: {
        driver: createFakeWebDriver((name) => driverResolver.resolve(name)),
      },
    });

    await kernel.registerPlugin(journalExecutorPlugin({ path: tempDb() }));
    await kernel.registerPlugin(secretStore);
    await kernel.registerPlugin(webPlugin);

    const invoiceFlow = workflow({
      id: "submit-invoice",
      input: z.object({ invoice: z.string() }),
      async run(ctx, input) {
        const page = await ctx.web.open("http://fixture.local");
        await ctx.step("fill-form", async () => {
          await page.locator("id=invoice-number").fill(input.invoice);
          await page.locator("id=api-secret").fill(ctx.secrets.ref("API_KEY"));
          return "filled";
        });
        return ctx.step("submit", async () => {
          await page.locator("role=button[name='Submit']").click();
          const text = await page.locator("id=status").read("value");
          return { status: String(text) };
        });
      },
    });

    try {
      const runtime = createRuntime({ kernel });
      const outcome = await runtime.run(invoiceFlow, { invoice: "INV-2026-99" }, { runId: "run-sdk-1" });
      expect(outcome).toEqual({
        status: "completed",
        runId: "run-sdk-1",
        result: { status: "Submitted INV-2026-99" },
        resumed: false,
      });

      const events = await runtime.events("run-sdk-1");
      const summary = await runtime.eventSummary("run-sdk-1");

      // Exit-test assertion: deterministic runs have zero model calls.
      expect(summary.model_calls).toBe(0);
      expect(summary.status).toBe("completed");
      expect(summary.actions_completed).toBe(4);
      expect(summary.actions_failed).toBe(0);

      for (const ev of events) {
        expect(RunEventSchema.parse(ev)).toEqual(ev);
        expect(ev.model_calls).toBe(0);
      }

      // Action events are tagged with their enclosing step name and target_id.
      const fillActions = events.filter((e) => e.type === "action.completed" && e.step === "fill-form");
      expect(fillActions.map((a) => a.action)).toEqual(["fill", "fill"]);
      const submitActions = events.filter((e) => e.type === "action.completed" && e.step === "submit");
      expect(submitActions.map((a) => a.action)).toEqual(["click", "read"]);

      // Threat Model T1: raw secret never appears in serialized event logs.
      const jsonl = formatRunEventsJsonl(events);
      expect(jsonl).not.toContain(SECRET_VALUE);
    } finally {
      await kernel.dispose();
    }
  });

  it("records action.failed events with masked errors when a locator times out", async () => {
    const SECRET_VALUE = "tw-secret-in-selector-4455";
    const kernel = new TaskwrightKernel();
    kernel.masker.register(SECRET_VALUE);
    const driverResolver = kernel.createDriverSecretResolver();

    await kernel.registerPlugin(journalExecutorPlugin({ path: tempDb() }));
    await kernel.registerPlugin(
      definePlugin({
        id: "playwright",
        provides: {
          driver: createFakeWebDriver((name) => driverResolver.resolve(name)),
        },
      }),
    );

    const failingFlow = workflow({
      id: "missing-button",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("http://fixture.local");
        return ctx.step("click-missing", async () => {
          await page.locator(`role=button[name='${SECRET_VALUE}']`, { timeoutMs: 80, pollIntervalMs: 20 }).click();
          return "unreachable";
        });
      },
    });

    try {
      const runtime = createRuntime({ kernel });
      const outcome = await runtime.run(failingFlow, {}, { runId: "run-fail-1" });
      expect(outcome.status).toBe("failed");

      const events = await runtime.events("run-fail-1");
      const summary = await runtime.eventSummary("run-fail-1");
      expect(summary.status).toBe("failed");
      expect(summary.actions_failed).toBe(1);
      expect(summary.model_calls).toBe(0);

      const failedAction = events.find((e) => e.type === "action.failed");
      expect(failedAction).toBeDefined();
      expect(failedAction?.step).toBe("click-missing");
      expect(failedAction?.action).toBe("click");
      expect(JSON.stringify(events)).not.toContain(SECRET_VALUE);
    } finally {
      await kernel.dispose();
    }
  });
});
