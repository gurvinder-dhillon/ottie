import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SecretRef,
  TargetDescriptor,
  UiNode,
} from "@taskwright/protocol";
import { readTraceBundle, readTreeDiff } from "@taskwright/trace";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

// PH1-T09: trace bundles written by the runtime, with in-memory drivers whose "screenshots" contain what is on screen,
// so a test can prove a secret never lands in the bundle.

const SECRET = "tw-trace-secret-77a1c0";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "tw-sdk-trace-"));
  dirs.push(d);
  return d;
};

/** Every file in a folder, recursively. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

/** A notes app: a field, a Save button, and a status label that appears after saving. */
function notesDriver(
  id: string,
  redacts: boolean,
  resolve: (name: string) => Promise<string>,
): DriverProvider & Record<string, unknown> {
  let value = "";
  let sensitive = false;
  let saved: string | undefined;
  let gen = 0;
  const states = { enabled: true, visible: true, focused: false };
  const target: TargetDescriptor = { id: `${id}-1`, kind: "custom", appName: id };
  return {
    id,
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: true,
      ...(redacts ? { redactedScreenshots: true } : {}),
    },
    canHandle: () => 0,
    listTargets: async () => [target],
    openPage: async () => target,
    closePage: async () => {},
    navigate: async () => {},
    launchApp: async () => target,
    closeApp: async () => {},
    snapshot: async () => {
      const children: UiNode[] = [
        // Like real drivers, the snapshot never carries the value of a field that received a secret.
        { ref: `@${gen}:note`, role: "textbox", name: "Note", states, hasChildren: false },
        { ref: `@${gen}:save`, role: "button", name: "Save", states, hasChildren: false },
      ];
      if (saved !== undefined) {
        children.push({
          ref: `@${gen}:status`,
          role: "text",
          name: `Saved ${saved.length} chars`,
          states,
          hasChildren: false,
        });
      }
      return {
        snapshotId: `s${gen}`,
        root: { ref: `@${gen}:w`, role: "window", name: "Notes", states, hasChildren: true, children },
      };
    },
    perform: async (_t: string, ref: string, action: ActionRequest): Promise<ActionResult> => {
      if (ref.endsWith(":note") && action.kind === "fill") {
        const v = action.value as string | SecretRef;
        sensitive = typeof v !== "string";
        value = typeof v === "string" ? v : await resolve(v.$secret);
        return { ok: true };
      }
      if (ref.endsWith(":save") && action.kind === "click") {
        saved = value;
        gen++;
        return { ok: true };
      }
      return { ok: false, error: { code: "UNSUPPORTED_ACTION", message: "no", retryable: false } };
    },
    // The "pixels" show the field's content, unless it holds a secret and the driver was asked to redact it.
    captureScreenshot: async (_t: string, _r?: unknown, options?: { redactSensitive?: boolean }) =>
      new TextEncoder().encode(`PNG field=${options?.redactSensitive && sensitive ? "█████" : value}`),
  };
}

const saveNote = workflow({
  id: "notes.save",
  input: z.object({ text: z.string() }),
  async run(ctx, input) {
    const app = await ctx.desktop.launch("notes");
    await ctx.step("type-plain", async () => {
      await app.locator("role=textbox[name='Note']").fill(input.text);
      return true;
    }); // the step's line is in the trace
    await ctx.step("type-secret-and-save", async () => {
      await app.locator("role=textbox[name='Note']").fill(ctx.secrets.ref("NOTE_SECRET"));
      await app.locator("role=button[name='Save']").click();
      return true;
    });
    return "saved";
  },
});

async function setup(redacts: boolean, traceDir: string, db: string) {
  const kernel = new TaskwrightKernel();
  await kernel.registerPlugin(
    definePlugin({
      id: "env",
      provides: { secrets: { resolve: async (n: string) => (n === "NOTE_SECRET" ? SECRET : "") } },
    }),
  );
  const resolver = kernel.createDriverSecretResolver();
  await kernel.registerPlugin(
    definePlugin({ id: "notes", provides: { driver: notesDriver("notes", redacts, (n) => resolver.resolve(n)) } }),
  );
  await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
  return { kernel, runtime: createRuntime({ kernel, desktopDriver: "notes", trace: { dir: traceDir } }) };
}

describe("trace bundles from the runtime (PH1-T09)", () => {
  for (const redacts of [false, true]) {
    it(`records steps, code locations, tree diffs and screenshots, with no secret anywhere (driver ${redacts ? "redacts" : "cannot redact"})`, async () => {
      const root = tmp();
      const { kernel, runtime } = await setup(redacts, join(root, "traces"), join(root, "journal.db"));
      try {
        expect(await runtime.run(saveNote, { text: "plain text" }, { runId: "run-1" })).toMatchObject({
          status: "completed",
        });
      } finally {
        await kernel.dispose();
      }
      const bundle = readTraceBundle(join(root, "traces", "run-1"));
      expect(bundle.manifest.identity?.flow.id).toBe("notes.save");
      expect(bundle.manifest.summary).toMatchObject({ status: "completed", model_calls: 0 });
      const [attempt] = bundle.manifest.attempts;
      expect(attempt?.status).toBe("completed");
      const [plain, secret] = attempt?.steps ?? [];
      expect(plain).toMatchObject({ name: "type-plain", status: "completed" });
      expect(plain?.location).toMatch(/^src\/tracing\.test\.ts:\d+:\d+$/);

      // The first capture of a target is all "added"; after saving, the status label is a diff.
      const [afterSave] = secret?.captures ?? [];
      expect(afterSave?.diff_counts).toEqual({ added: 1, removed: 0, changed: 0 });
      expect(readTreeDiff(bundle.dir, afterSave?.diff ?? "").added).toEqual([
        'window["Notes"] > text["Saved 22 chars"]',
      ]);

      // Before any secret: a plain screenshot. After the secret: redacted, or skipped when the driver cannot redact.
      expect(plain?.captures[0]?.screenshot).toBe("a1/000-type-plain/notes-1.png");
      expect(readFileSync(join(bundle.dir, plain?.captures[0]?.screenshot ?? "")).toString()).toContain("plain text");
      if (redacts) {
        expect(readFileSync(join(bundle.dir, afterSave?.screenshot ?? "")).toString()).toContain("█████");
      } else {
        expect(afterSave?.screenshot).toBeUndefined();
        expect(afterSave?.screenshot_skipped).toContain("cannot redact");
      }

      // Actions carry the line of the flow that called them.
      const actions = bundle.events.filter((e) => e.type === "action.completed");
      expect(actions).toHaveLength(3);
      for (const action of actions) expect(action.location).toMatch(/^src\/tracing\.test\.ts:\d+:\d+$/);

      for (const file of files(bundle.dir)) expect(readFileSync(file).includes(SECRET), file).toBe(false);
    });
  }

  it("adds an attempt when a run resumes, and gives child runs their own bundle", async () => {
    const root = tmp();
    const db = join(root, "journal.db");
    let fail = true;
    const child = workflow({ id: "child", input: z.object({}), run: (ctx) => ctx.step("x", () => 1) });
    const parent = workflow({
      id: "parent",
      input: z.object({}),
      async run(ctx) {
        await ctx.callFlow("kid", child, {});
        return ctx.step(
          "flaky",
          () => {
            if (fail) throw new Error("try again");
            return 2;
          },
          { readOnly: true },
        );
      },
    });
    const { kernel, runtime } = await setup(false, join(root, "traces"), db);
    try {
      expect(await runtime.run(parent, {}, { runId: "p" })).toMatchObject({ status: "failed" });
      fail = false;
      expect(await runtime.run(parent, {}, { runId: "p" })).toMatchObject({ status: "completed" });
    } finally {
      await kernel.dispose();
    }
    const bundle = readTraceBundle(join(root, "traces", "p"));
    expect(bundle.manifest.attempts.map((a) => [a.status, a.steps.map((s) => `${s.name}:${s.status}`)])).toEqual([
      ["failed", ["kid:completed", "flaky:failed"]],
      ["completed", ["flaky:completed"]], // kid replayed: its body did not run again
    ]);
    expect(bundle.manifest.attempts[0]?.steps[1]?.error).toBe("try again");
    expect(readTraceBundle(join(root, "traces", "p_kid")).manifest.identity?.trigger).toEqual({
      kind: "flow",
      id: "p",
    });
  });
});
