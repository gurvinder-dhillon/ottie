import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { summarizeRunEvents } from "@taskwright/protocol";
import { TraceBundleWriter } from "@taskwright/trace";
import { runCli } from "./cli.js";
import { runFlowSnapshotTest } from "./commands/test.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-cli-test-cmd-"));
  dirs.push(dir);
  return dir;
}

describe("taskwright test (PH1-T16)", () => {
  it("runs a flow against a multi-screen recorded snapshot JSON with secret masking and --expect", async () => {
    const dir = makeDir();
    const SECRET = "tw-test-cmd-secret-9c2a";
    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;

    try {
      writeFileSync(
        join(dir, "invoice.flow.mjs"),
        `export default {
          id: "test.invoice-replay",
          input: { safeParse: (v) => ({ success: true, data: v }) },
          async run(ctx, input) {
            const page = await ctx.web.open("https://portal.example/invoices");
            return ctx.step("submit", async () => {
              await page.locator("id=invoice-number").fill(input.invoice);
              await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
              await page.locator("role=button[name='Submit Invoice']").click();
              const status = page.locator("id=submission-status");
              await status.waitFor({ hasText: "Submitted" });
              return { status: await status.textContent() };
            });
          },
        };\n`,
      );

      writeFileSync(
        join(dir, "portal.snapshot.json"),
        JSON.stringify({
          screens: [
            {
              snapshotId: "screen-form",
              root: {
                role: "window",
                name: "Invoice Portal",
                children: [
                  { role: "textbox", name: "Invoice Number", automationId: "invoice-number", value: "" },
                  { role: "textbox", name: "API Secret", automationId: "api-secret", value: "" },
                  { role: "button", name: "Submit Invoice" },
                  { role: "text", name: "Ready", automationId: "submission-status", value: "Ready" },
                ],
              },
            },
            {
              snapshotId: "screen-done",
              root: {
                role: "window",
                name: "Invoice Portal",
                children: [
                  {
                    role: "text",
                    name: "Submitted: INV-42",
                    automationId: "submission-status",
                    value: "Submitted: INV-42",
                  },
                ],
              },
            },
          ],
        }),
      );

      const stdout: string[] = [];
      const stderr: string[] = [];
      const code = await runCli(
        [
          "test",
          "invoice.flow.mjs",
          "--snapshot",
          "portal.snapshot.json",
          "--input",
          JSON.stringify({ invoice: "INV-42" }),
          "--expect",
          JSON.stringify({ status: "Submitted: INV-42" }),
          "--json",
        ],
        { cwd: dir, stdout: (s) => stdout.push(s), stderr: (s) => stderr.push(s) },
      );

      expect(code, stderr.join("\n")).toBe(0);
      const outputText = stdout.join("\n");
      expect(outputText).not.toContain(SECRET);
      const payload = JSON.parse(outputText) as {
        ok: boolean;
        flowId: string;
        status: string;
        modelCalls: number;
        actionCount: number;
        result: { status: string };
      };
      expect(payload).toMatchObject({
        ok: true,
        flowId: "test.invoice-replay",
        status: "completed",
        modelCalls: 0,
        result: { status: "Submitted: INV-42" },
      });
      expect(payload.actionCount).toBe(3);

      // Mismatched --expect exits 1 with a clear mismatch error.
      const failStdout: string[] = [];
      const failCode = await runCli(
        [
          "test",
          "invoice.flow.mjs",
          "--snapshot",
          "portal.snapshot.json",
          "--input",
          JSON.stringify({ invoice: "INV-42" }),
          "--expect",
          JSON.stringify({ status: "WRONG" }),
          "--json",
        ],
        { cwd: dir, stdout: (s) => failStdout.push(s), stderr: () => {} },
      );
      expect(failCode).toBe(1);
      expect(JSON.parse(failStdout.join("\n"))).toMatchObject({ ok: false });
    } finally {
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
  });

  it("replays a desktop flow directly against a recorded trace bundle directory", async () => {
    const dir = makeDir();
    const tracesRoot = join(dir, ".taskwright", "traces");
    mkdirSync(tracesRoot, { recursive: true });

    const writer = new TraceBundleWriter(tracesRoot, "rec-desktop-1", (s) => s);
    const treePath = writer.writeJson(`${writer.stepDir(0, "read-status")}/before.tree.json`, {
      role: "window",
      name: "Fixture App",
      states: { enabled: true, visible: true, focused: true },
      children: [
        {
          role: "text",
          name: "Ready",
          value: "Ready (trace-bundle)",
          automationId: "submission-status",
          states: { enabled: true, visible: true, focused: false },
        },
      ],
    });
    writer.addStep({
      index: 0,
      name: "read-status",
      status: "completed",
      started_at: new Date().toISOString(),
      duration_ms: 5,
      captures: [{ target_id: "desktop-1", target_kind: "desktop", tree: treePath }],
    });
    writer.finish("completed", [], summarizeRunEvents([], "rec-desktop-1"));

    writeFileSync(
      join(dir, "desktop.flow.mjs"),
      `export default {
        id: "test.desktop-trace-replay",
        input: { safeParse: (v) => ({ success: true, data: v }) },
        async run(ctx) {
          const app = await ctx.desktop.launch("TaskwrightFixture");
          return ctx.step("read-status", () => app.locator("id=submission-status").textContent());
        },
      };\n`,
    );

    const res = await runFlowSnapshotTest({
      cwd: dir,
      flowFile: "desktop.flow.mjs",
      snapshotPath: writer.dir,
      expectedResult: "Ready (trace-bundle)",
    });

    expect(res.ok).toBe(true);
    expect(res.result).toBe("Ready (trace-bundle)");
    expect(res.modelCalls).toBe(0);
  });
});
