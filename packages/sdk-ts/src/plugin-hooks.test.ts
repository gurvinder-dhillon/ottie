import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  PluginActionDispatchEvent,
  SnapshotResult,
  TargetDescriptor,
} from "@taskwright/protocol";
import { createLocalRuntime, createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".taskwright-plugins-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createHookDriver(performed: string[]): DriverProvider & {
  openPage(url?: string): Promise<TargetDescriptor>;
  closePage(targetId: string): Promise<void>;
  navigate(targetId: string, url: string): Promise<void>;
} {
  return {
    id: "playwright",
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: false,
    },
    canHandle: (target) => (target.kind === "web" ? 100 : 0),
    async listTargets() {
      return [{ id: "hook-target", kind: "web", url: "http://fixture.local" }];
    },
    async openPage(url = "http://fixture.local") {
      return { id: "hook-target", kind: "web", url };
    },
    async closePage() {},
    async navigate() {},
    async snapshot(): Promise<SnapshotResult> {
      return {
        snapshotId: "hook-snapshot",
        root: {
          ref: "@root",
          role: "window",
          name: "Fixture",
          states: { enabled: true, visible: true, focused: true },
          hasChildren: true,
          children: ["Continue", "Wire transfer"].map((name, index) => ({
            ref: `@button-${index}`,
            role: "button" as const,
            name,
            states: { enabled: true, visible: true, focused: false },
            hasChildren: false,
          })),
        },
      };
    },
    async perform(_targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
      performed.push(`${action.kind}:${ref}`);
      return { ok: true };
    },
  };
}

describe("@taskwright/sdk plugin hooks (PH1-T18)", () => {
  it("invokes beforeAction, afterAction, and onTargetNotFound for runtime locator operations", async () => {
    const dir = makeTempDir();
    const performed: string[] = [];
    const hookEvents: string[] = [];
    const kernel = new TaskwrightKernel();

    await kernel.registerPlugin(
      journalExecutorPlugin({
        path: join(dir, "journal.db"),
      }),
    );
    await kernel.registerPlugin(
      definePlugin({
        id: "hook-observer",
        provides: {
          hooks: {
            beforeAction(_ctx, event) {
              hookEvents.push(`before:${event.targetName}`);
            },
            afterAction(_ctx, event, result) {
              hookEvents.push(`after:${event.targetName}:${result.ok}`);
            },
            onTargetNotFound(_ctx, selector) {
              hookEvents.push(`missing:${selector.raw}`);
            },
          },
        },
        setup(ctx) {
          ctx.wrap<PluginActionDispatchEvent, ActionResult>("action.perform", async (event, next) => {
            hookEvents.push(`dispatch:${event.action.kind}`);
            return next();
          });
        },
      }),
    );
    await kernel.registerPlugin(definePlugin({ id: "hook-driver", provides: { driver: createHookDriver(performed) } }));

    const flow = workflow({
      id: "exercise-plugin-hooks",
      input: z.object({}),
      async run(ctx) {
        const page = await ctx.web.open("http://fixture.local");
        await ctx.step("safe-action", async () => {
          await page.locator("role=button[name='Continue']").click();
          return "continued";
        });
        await ctx.step("missing-target", async () => {
          try {
            await page.locator("role=button[name='Missing']", { timeoutMs: 40, pollIntervalMs: 10 }).click();
          } catch {
            return "not-found";
          }
          return "unexpectedly-found";
        });
        await ctx.step("wire-transfer", async () => {
          await page.locator("role=button[name='Wire transfer']").click();
          return "transferred";
        });
        return "done";
      },
    });

    try {
      const runtime = createRuntime({ kernel });
      const outcome = await runtime.run(flow, {}, { runId: "plugin-hooks-run" });

      expect(outcome).toMatchObject({ status: "completed", result: "done" });
      expect(hookEvents).toEqual([
        "before:Continue",
        "dispatch:click",
        "after:Continue:true",
        "missing:role=button[name='Missing']",
        "before:Wire transfer",
        "dispatch:click",
        "after:Wire transfer:true",
      ]);
      expect(performed).toHaveLength(2);
    } finally {
      await kernel.dispose();
    }
  });

  it("discovers and runs a single-file guard plugin from .taskwright/plugins", async () => {
    const dir = makeTempDir();
    const pluginDir = join(dir, ".taskwright", "plugins");
    mkdirSync(pluginDir, { recursive: true });
    copyFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../examples/wire-transfer-guard.ts"),
      join(pluginDir, "wire-transfer-guard.ts"),
    );

    const runtime = await createLocalRuntime({ cwd: dir, drivers: { web: false } });
    const performed: string[] = [];
    try {
      expect(runtime.kernel.plugins.has("wire-transfer-guard")).toBe(true);

      await runtime.kernel.registerPlugin(
        definePlugin({ id: "guard-driver", provides: { driver: createHookDriver(performed) } }),
      );
      const flow = workflow({
        id: "guard-wire-transfer",
        input: z.object({}),
        async run(ctx) {
          const page = await ctx.web.open("http://fixture.local");
          return ctx.step("transfer", async () => {
            await page.locator("role=button[name='Wire transfer']").click();
            return "transferred";
          });
        },
      });

      const outcome = await runtime.run(flow, {}, { runId: "guard-run" });
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.error).toContain("Blocked potentially destructive action");
      }
      expect(performed).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });
});
