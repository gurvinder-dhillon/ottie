import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { RunEventSummary, UiNode } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { TraceBundleWriter, diffTrees, toTraceNode, writeTraceViewer } from "@taskwright/trace";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

// PH1-T10: the trace viewer, tested as a user sees it: index.html opened from disk in Chromium (web-fixtures CI job).

interface Fixture {
  url: string;
  close(): Promise<void>;
}

const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;
let dir: string;
let browser: Browser;

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-viewer-"));
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await fixture?.close();
  rmSync(dir, { recursive: true, force: true });
});

const flow = (check: boolean) =>
  workflow({
    id: "finance.viewer-invoice",
    version: "3.1.0",
    input: z.object({ url: z.string(), invoice: z.string() }),
    async run(ctx, input) {
      const page = await ctx.web.open(input.url);
      return ctx.step(
        "submit-invoice",
        async () => {
          await page.locator("id=invoice-number").fill(input.invoice);
          await page.locator("role=button[name='Submit Invoice']").click();
          const status = page.locator("id=submission-status");
          await status.waitFor({ hasText: input.invoice });
          return status.textContent();
        },
        check ? { postCondition: (text) => text.includes(input.invoice) } : {},
      );
    },
  });

async function run(variant: string, runId: string, opts: { update?: boolean; check?: boolean } = {}) {
  const kernel = new TaskwrightKernel();
  try {
    await kernel.registerPlugin(
      definePlugin({
        id: "s",
        provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => "" })] },
      }),
    );
    const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
    await kernel.registerPlugin(definePlugin({ id: "playwright", provides: { driver } }));
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    const runtime = createRuntime({ kernel, trace: { dir: join(dir, "traces") } });
    const url = variant ? `${fixture.url}?variant=${variant}` : fixture.url;
    return await runtime.run(
      flow(opts.check ?? true),
      { url, invoice: runId },
      {
        runId,
        lockfile: { flowPath: join(dir, "invoice.flow.ts"), ...(opts.update ? { update: true } : {}) },
      },
    );
  } finally {
    await kernel.dispose();
  }
}

/** Opens a bundle's viewer from disk, failing the test on any console error (including CSP violations). */
async function open(bundle: string): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(pathToFileURL(join(bundle, "index.html")).href);
  return { page, errors };
}

describe("trace viewer (PH1-T10)", () => {
  it("shows a healed run: identity, steps, heals, screenshot, tree diff and network", async () => {
    expect(await run("", "record-1", { update: true })).toMatchObject({ status: "completed" });
    expect(await run("renamed-id", "healed-1")).toMatchObject({ status: "completed" });

    const { page, errors } = await open(join(dir, "traces", "healed-1"));
    await expect(page.locator("header h1").textContent()).resolves.toBe("finance.viewer-invoice");
    await expect(page.locator("header").textContent()).resolves.toContain("3.1.0");
    await expect(page.locator("header").textContent()).resolves.not.toMatch(/null|undefined/); // no missing field printed
    const step = page.getByRole("button", { name: /submit-invoice/ });
    await expect(step.textContent()).resolves.toContain("heal accepted");
    await expect(step.getAttribute("aria-current")).resolves.toBe("true"); // opened by default

    const detail = page.locator("#detail");
    await expect(detail.locator("tr.heal").first().textContent()).resolves.toContain("name"); // the strategy
    await expect(
      detail.locator("code", { hasText: /viewer\.browser\.test\.ts:\d+:\d+/ }).count(),
    ).resolves.toBeGreaterThan(0);
    const shot = detail.locator(".capture img").first();
    await shot.waitFor();
    expect(
      await shot.evaluate((img) => {
        const image = img as unknown as { complete: boolean; naturalWidth: number };
        return image.complete && image.naturalWidth > 0;
      }),
    ).toBe(true);
    await expect(detail.locator("ul.diff li.add").count()).resolves.toBeGreaterThan(0);

    await page.getByRole("button", { name: /Network/ }).click();
    await expect(detail.locator("td", { hasText: "GET" }).count()).resolves.toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await page.close();
  }, 90_000);

  it("opens a failed run on its failed step", async () => {
    expect(await run("removed", "failed-1")).toMatchObject({ status: "failed" });
    const { page, errors } = await open(join(dir, "traces", "failed-1"));
    const step = page.getByRole("button", { name: /submit-invoice/ });
    await expect(step.getAttribute("aria-current")).resolves.toBe("true");
    await expect(page.locator("#detail p.failed").textContent()).resolves.toContain("id=invoice-number");
    await expect(page.locator("#detail tr.failed").count()).resolves.toBe(1); // the failed action, with its line
    expect(errors).toEqual([]);
    await page.close();
  }, 90_000);

  it("never runs markup from the application or the run: it is shown as text", async () => {
    const payload = `<img src=x onerror="window.__pwned=1">`;
    const states = { enabled: true, visible: true, focused: false };
    const node: UiNode = {
      ref: "@r",
      role: "window",
      name: "App",
      states,
      hasChildren: true,
      children: [{ ref: "@f", role: "textbox", name: payload, states, hasChildren: false }],
    };
    const writer = new TraceBundleWriter(join(dir, "traces"), "xss-1", (t) => t);
    const step = `</script><script>window.__pwned=2</script>`;
    const tree = toTraceNode(node);
    const stepDir = writer.stepDir(0, step);
    writer.addStep({
      index: 0,
      name: step,
      status: "failed",
      error: payload,
      started_at: new Date().toISOString(),
      duration_ms: 1,
      captures: [
        {
          target_id: "t",
          target_kind: "web",
          tree: writer.writeJson(`${stepDir}/t.tree.json`, tree),
          diff: writer.writeJson(`${stepDir}/t.diff.json`, diffTrees(undefined, tree)),
        },
      ],
    });
    writer.finish(
      "failed",
      [
        {
          seq: 1,
          run_id: "xss-1",
          ts: new Date().toISOString(),
          type: "action.failed",
          step,
          selector: payload,
          model_calls: 0,
        },
      ],
      { run_id: "xss-1", status: "failed", model_calls: 0 } as RunEventSummary,
    );
    writeTraceViewer(writer.dir);

    const { page, errors } = await open(writer.dir);
    await expect(page.evaluate("window.__pwned")).resolves.toBeUndefined();
    await expect(page.locator("#detail h2").textContent()).resolves.toContain("</script>");
    await expect(page.locator("#detail ul.diff").textContent()).resolves.toContain("<img src=x onerror=");
    await expect(page.locator("#detail img").count()).resolves.toBe(0); // the payload's <img> was never created
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);
});
