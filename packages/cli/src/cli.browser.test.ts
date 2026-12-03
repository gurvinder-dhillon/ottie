import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./index.js";

interface WebFixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; apiSecret: string }>;
  close(): Promise<void>;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const fixturePath = resolve(here, "../../../fixtures/web/server.mjs");
const SECRET = "tw-cli-web-secret-33bb99";

let fixture: WebFixture;
let dir: string;

beforeAll(async () => {
  const mod = (await import(pathToFileURL(fixturePath).href)) as {
    startWebFixtureServer(): Promise<WebFixture>;
  };
  fixture = await mod.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-cli-browser-"));
});

afterAll(async () => {
  await fixture?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function captureCli(argv: readonly string[], cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return runCli(argv, {
    cwd,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  }).then((code) => ({
    code,
    stdout: stdout.join("\n"),
    stderr: stderr.join("\n"),
  }));
}

describe("@taskwright/cli web flow via init config (PH0-T24)", () => {
  it("runs a web flow from a project scaffolded by taskwright init with Playwright and secrets-env loaded", async () => {
    const init = await captureCli(["init"], dir);
    expect(init.code, init.stderr).toBe(0);

    const webFlowPath = join(dir, "flows", "web-invoice.mjs");
    writeFileSync(
      webFlowPath,
      `export default {
        id: "example.web-invoice",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx, input) {
          const page = await ctx.web.open(input.portal);
          return ctx.step("submit", async () => {
            await page.locator("id=invoice-number").fill(input.invoice);
            await page.locator("id=invoice-amount").fill("88.00");
            await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
            await page.locator("role=button[name='Submit Invoice']").click();
            return String(await page.locator("id=submission-status").read("text"));
          });
        },
      };\n`,
      "utf8",
    );

    const prevSecret = process.env["PORTAL_API_SECRET"];
    process.env["PORTAL_API_SECRET"] = SECRET;
    try {
      const run = await captureCli(
        [
          "run",
          "flows/web-invoice.mjs",
          "--run-id",
          "cli-web-1",
          "--input",
          JSON.stringify({ portal: fixture.url, invoice: "INV-CLI-WEB-1" }),
          "--json",
        ],
        dir,
      );
      expect(run.code, run.stderr).toBe(0);
      const parsed = JSON.parse(run.stdout) as { status: string; model_calls: number; result: string };
      expect(parsed.status).toBe("completed");
      expect(parsed.model_calls).toBe(0);
      expect(parsed.result).toContain("INV-CLI-WEB-1");
      expect(run.stdout).not.toContain(SECRET);
      expect(fixture.submissions.some((s) => s.invoiceNumber === "INV-CLI-WEB-1" && s.apiSecret === SECRET)).toBe(true);
    } finally {
      if (prevSecret === undefined) delete process.env["PORTAL_API_SECRET"];
      else process.env["PORTAL_API_SECRET"] = prevSecret;
    }
  }, 60_000);
});

describe("@taskwright/cli healing with the flow's lockfile (PH1-T03)", () => {
  it("records the lockfile with --update-lockfile, then heals a renamed field without writing it", async () => {
    const project = mkdtempSync(join(tmpdir(), "tw-cli-heal-"));
    try {
      expect((await captureCli(["init"], project)).code).toBe(0);
      writeFileSync(
        join(project, "flows", "heal.mjs"),
        `export default {
          id: "example.heal",
          input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
          async run(ctx, input) {
            const page = await ctx.web.open(input.url);
            return ctx.step(
              "submit",
              async () => {
                await page.locator("id=invoice-number").fill(input.invoice);
                await page.locator("role=button[name='Submit Invoice']").click();
                return String(await page.locator("id=submission-status").read("text"));
              },
              { postCondition: (text) => text.includes(input.invoice) },
            );
          },
        };\n`,
        "utf8",
      );
      const run = (url: string, invoice: string, ...flags: string[]) =>
        captureCli(
          ["run", "flows/heal.mjs", "--input", JSON.stringify({ url, invoice }), "--json", "--events", ...flags],
          project,
        );

      const recorded = await run(fixture.url, "INV-CLI-REC", "--update-lockfile");
      expect(recorded.code, recorded.stderr).toBe(0);
      const lockPath = join(project, "flows", "heal.lock.json");
      const lock = readFileSync(lockPath, "utf8");
      expect(lock).toContain('"submit / invoice-number"');

      const healed = await run(`${fixture.url}?variant=renamed-id`, "INV-CLI-HEAL");
      expect(healed.code, healed.stderr).toBe(0);
      const out = JSON.parse(healed.stdout) as {
        status: string;
        events: Array<{ type: string; heal_strategy?: string }>;
      };
      expect(out.status).toBe("completed");
      expect(out.events.filter((e) => e.type === "heal.accepted").map((e) => e.heal_strategy)).toEqual(["name"]);
      expect(readFileSync(lockPath, "utf8")).toBe(lock);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("taskwright fix on a mutated fixture (PH1-T11)", () => {
  it("diagnoses a failed run from its trace, an agent patches the selector, and --retry completes the same run", async () => {
    const project = mkdtempSync(join(tmpdir(), "tw-cli-fix-"));
    try {
      expect((await captureCli(["init"], project)).code).toBe(0);
      const flowFile = join(project, "flows", "invoice.mjs");
      // No postCondition: healing may find the element but must not use it, so this run fails on the redesign.
      writeFileSync(
        flowFile,
        `export default {
          id: "example.fix",
          input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
          async run(ctx, input) {
            const page = await ctx.web.open(input.url);
            const status = page.locator("id=submission-status");
            return ctx.step(
              "submit",
              async () => {
                await page.locator("id=invoice-number").fill(input.invoice);
                await page.locator("role=button[name='Submit Invoice']").click();
                return String(await status.read("text"));
              },
              // Safe to re-run when nothing was submitted on this page yet.
              { check: async () => ((await status.count()) > 0 ? String(await status.read("text")) : undefined) },
            );
          },
        };\n`,
        "utf8",
      );
      const cli = (...args: string[]) => captureCli(args, project);

      expect(
        (
          await cli(
            "run",
            "flows/invoice.mjs",
            "--input",
            JSON.stringify({ url: fixture.url, invoice: "INV-FIX-0" }),
            "--update-lockfile",
          )
        ).code,
      ).toBe(0);

      const broken = await cli(
        "run",
        "flows/invoice.mjs",
        "--input",
        JSON.stringify({ url: `${fixture.url}?variant=redesigned`, invoice: "INV-FIX-1" }),
        "--run-id",
        "fix-1",
        "--trace",
        "--json",
      );
      expect(JSON.parse(broken.stdout)).toMatchObject({ status: "failed" });

      const diagnosed = await cli("fix", "fix-1", "--flow", "flows/invoice.mjs", "--json");
      expect(diagnosed.code, diagnosed.stderr).toBe(0);
      const d = JSON.parse(diagnosed.stdout) as {
        step: string;
        failedAction: { selector: string; location: string };
        trace: { dir: string; screen: string };
        candidates: Array<{ selector: string; strategy: string; healable: boolean }>;
        heals: { skipped: unknown[] };
        hints: string[];
      };
      expect(d.step).toBe("submit");
      expect(d.failedAction.selector).toBe("id=invoice-number");
      expect(d.failedAction.location).toMatch(/^flows\/invoice\.mjs:\d+:\d+$/);
      expect(readFileSync(join(d.trace.dir, d.trace.screen), "utf8")).toContain("inv-ref"); // the failing screen
      expect(d.candidates[0]).toMatchObject({ selector: "id=inv-ref", strategy: "structural-diff", healable: true });
      expect(d.heals.skipped).toHaveLength(1);
      expect(d.hints.join(" ")).toContain("no postCondition");
      const human = await cli("fix", "fix-1", "--flow", "flows/invoice.mjs");
      expect(human.stdout).toContain("candidates:");

      // The coding agent applies the suggestion to the line the diagnosis named, then retries the same run.
      writeFileSync(
        flowFile,
        readFileSync(flowFile, "utf8").replace('"id=invoice-number"', `"${d.candidates[0]?.selector}"`),
      );
      const retried = await cli("fix", "fix-1", "--flow", "flows/invoice.mjs", "--retry", "--json");
      expect(retried.code, retried.stdout + retried.stderr).toBe(0);
      expect(JSON.parse(retried.stdout)).toMatchObject({ runId: "fix-1", status: "completed" });
      expect(fixture.submissions.filter((s) => s.invoiceNumber === "INV-FIX-1")).toHaveLength(1);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);

  it("writes a run's accepted heals into the lockfile working copy with --apply-heals", async () => {
    const project = mkdtempSync(join(tmpdir(), "tw-cli-fix-heals-"));
    try {
      expect((await captureCli(["init"], project)).code).toBe(0);
      writeFileSync(
        join(project, "flows", "heal.mjs"),
        `export default {
          id: "example.fix-heals",
          input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
          async run(ctx, input) {
            const page = await ctx.web.open(input.url);
            return ctx.step(
              "submit",
              async () => {
                await page.locator("id=invoice-number").fill(input.invoice);
                await page.locator("role=button[name='Submit Invoice']").click();
                return String(await page.locator("id=submission-status").read("text"));
              },
              { postCondition: (text) => text.includes(input.invoice) },
            );
          },
        };\n`,
        "utf8",
      );
      const cli = (...args: string[]) => captureCli(args, project);
      const input = (url: string, invoice: string) => JSON.stringify({ url, invoice });
      expect(
        (await cli("run", "flows/heal.mjs", "--input", input(fixture.url, "INV-H0"), "--update-lockfile")).code,
      ).toBe(0);
      const lockPath = join(project, "flows", "heal.lock.json");
      const before = readFileSync(lockPath, "utf8");

      const healed = await cli(
        "run",
        "flows/heal.mjs",
        "--input",
        input(`${fixture.url}?variant=renamed-id`, "INV-H1"),
        "--run-id",
        "heal-1",
        "--trace",
      );
      expect(healed.code, healed.stderr).toBe(0);
      expect(readFileSync(lockPath, "utf8")).toBe(before); // the run itself never writes the lockfile

      const applied = await cli("fix", "heal-1", "--flow", "flows/heal.mjs", "--apply-heals", "--json");
      expect(applied.code, applied.stderr).toBe(0);
      expect(JSON.parse(applied.stdout)).toMatchObject({ applied: ["submit / invoice-number"] });
      expect(readFileSync(lockPath, "utf8")).toContain('"automationId": "invoice-no"');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);
});
