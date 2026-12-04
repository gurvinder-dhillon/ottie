import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalRuntime, DriverUnavailableError, newRunId, workflow, z } from "./index.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-local-runtime-"));
  dirs.push(dir);
  return dir;
}

describe("createLocalRuntime (PH1-T42)", () => {
  it("runs a durable flow with only @taskwright/sdk imported and disposes via `await using`", async () => {
    const dir = makeDir();
    const flow = workflow({
      id: "local.greet",
      input: z.object({ name: z.string() }),
      async run(ctx, input) {
        return ctx.step("greet", () => `hello ${input.name}`, { readOnly: true });
      },
    });

    const runId = newRunId();
    {
      await using runtime = await createLocalRuntime({ cwd: dir });
      const outcome = await runtime.run(flow, { name: "alpha" }, { runId });
      expect(outcome).toMatchObject({ status: "completed", result: "hello alpha" });
      const events = await runtime.events(runId);
      expect(events.some((e) => e.type === "run.completed")).toBe(true);
      // Neither driver was touched, so neither was loaded.
      expect(runtime.kernel.getDriver("playwright")).toBeUndefined();
      expect(runtime.kernel.getDriver("provider-agent-desktop")).toBeUndefined();
    }

    // Default journal lives at <cwd>/.taskwright/journal.db.
    expect(existsSync(join(dir, ".taskwright", "journal.db"))).toBe(true);
  });

  it("loads taskwright.config.json project, environment profile, and journal path", async () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify({
        name: "acme-finance",
        environment: "staging",
        environments: {
          staging: { journal: ".taskwright/staging.db" },
          prod: { journal: ".taskwright/prod.db" },
        },
      }),
    );

    const flow = workflow({
      id: "local.profile",
      input: z.object({}),
      run: (ctx) => ctx.step("ping", () => "pong", { readOnly: true }),
    });

    await using runtime = await createLocalRuntime({ cwd: dir, environment: "prod" });
    const outcome = await runtime.run(flow, {}, { runId: "prof-1" });
    expect(outcome).toMatchObject({ status: "completed", result: "pong" });
    expect(existsSync(join(dir, ".taskwright", "prod.db"))).toBe(true);
    const events = await runtime.events("prof-1");
    expect(events[0]).toMatchObject({ project: "acme-finance", environment: "prod" });
  });

  it("loads custom drivers lazily on first use and respects drivers: { web: false }", async () => {
    const dir = makeDir();
    let factoryCalls = 0;

    const webFlow = workflow({
      id: "local.lazy-web",
      input: z.object({ url: z.string() }),
      async run(ctx, input) {
        await ctx.web.open(input.url);
        return "opened";
      },
    });

    await using disabled = await createLocalRuntime({ cwd: dir, drivers: { web: false } });
    const failed = await disabled.run(webFlow, { url: "https://example.test" }, { runId: "no-web-1" });
    expect(failed.status).toBe("failed");
    if (failed.status === "failed") {
      expect(failed.error).toContain("ctx.web");
    }

    await using custom = await createLocalRuntime({
      cwd: dir,
      journal: join(dir, "custom.db"),
      drivers: {
        web: () => {
          factoryCalls += 1;
          return {
            id: "playwright",
            capabilities: {
              backgroundActions: true,
              skeletonDrill: false,
              nativeQueryPushdown: false,
              screenshots: false,
            },
            canHandle: () => 1,
            listTargets: async () => [],
            snapshot: async () => ({
              snapshotId: "s",
              root: {
                ref: "@r",
                role: "window" as const,
                name: "t",
                states: { enabled: true, visible: true, focused: false },
                hasChildren: false,
              },
            }),
            perform: async () => ({ ok: true }),
            openPage: async () => ({ id: "p1", kind: "web" as const, title: "t" }),
            closePage: async () => {},
            navigate: async () => {},
          };
        },
      },
    });
    // Factory has NOT been called yet — lazy on first use!
    expect(factoryCalls).toBe(0);
    const ok = await custom.run(webFlow, { url: "https://example.test" }, { runId: "custom-web-1" });
    expect(ok).toMatchObject({ status: "completed", result: "opened" });
    expect(factoryCalls).toBe(1);
    void DriverUnavailableError;
  });
});
