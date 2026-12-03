import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import type { Page } from "playwright";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { readTraceBundle } from "@taskwright/trace";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

// PH1-T09 in Chromium against the web fixture (web-fixtures CI job): network metadata without bodies or secrets, and
// a screenshot in which Playwright painted over the field that received a secret.

interface Fixture {
  url: string;
  close(): Promise<void>;
}

const SECRET = "tw-trace-browser-secret-4c1e9b";
const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;
let dir: string;

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-trace-browser-"));
});

afterAll(async () => {
  await fixture?.close();
  rmSync(dir, { recursive: true, force: true });
});

function files(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const full = join(folder, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

type Box = { x: number; y: number; width: number; height: number };

/** The flow fills the form (secret included), records where the fields are, and stops before submitting. */
const fillForm = workflow({
  id: "finance.fill-invoice",
  input: z.object({ portal: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step("fill", async () => {
      await page.locator("id=invoice-number").fill("INV-TRACE-1");
      await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
      const pw = page.playwright<Page>();
      const box = async (sel: string) => (await pw.locator(sel).boundingBox()) as Box;
      return { secret: await box("#api-secret"), invoice: await box("#invoice-number") };
    });
  },
});

/** The share of pure-black pixels inside `box` of a PNG, decoded in Chromium (1 = fully painted over). */
async function blackShare(png: Buffer, box: Box): Promise<number> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const args = JSON.stringify({
      src: `data:image/png;base64,${png.toString("base64")}`,
      x: Math.ceil(box.x) + 1,
      y: Math.ceil(box.y) + 1,
      w: Math.floor(box.width) - 2,
      h: Math.floor(box.height) - 2,
    });
    // Runs in the page (a string, because the SDK compiles without DOM types).
    return (await page.evaluate(`(async ({ src, x, y, w, h }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const g = canvas.getContext("2d");
      g.drawImage(img, 0, 0);
      const data = g.getImageData(x, y, w, h).data;
      let black = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) black++;
      return black / (data.length / 4);
    })(${args})`)) as number;
  } finally {
    await browser.close();
  }
}

describe("trace bundles in Chromium (PH1-T09)", () => {
  it("records network metadata and a screenshot with the secret field painted over, and no secret anywhere", async () => {
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(
        definePlugin({
          id: "secrets",
          provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
        }),
      );
      const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
      await kernel.registerPlugin(definePlugin({ id: "playwright", provides: { driver } }));
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
      const runtime = createRuntime({ kernel, trace: { dir: join(dir, "traces") } });
      const outcome = await runtime.run(fillForm, { portal: fixture.url }, { runId: "web-trace-1" });
      expect(outcome.status).toBe("completed");
      const boxes = outcome.status === "completed" ? (outcome.result as { secret: Box; invoice: Box }) : undefined;

      const bundle = readTraceBundle(join(dir, "traces", "web-trace-1"));
      expect(bundle.network).toContainEqual(
        expect.objectContaining({ method: "GET", url: `${fixture.url.replace(/\/$/, "")}/`, status: 200 }),
      );
      const capture = bundle.manifest.attempts[0]?.steps[0]?.captures[0];
      expect(capture?.screenshot).toBeDefined();
      expect(capture?.diff_counts?.added).toBeGreaterThan(5);

      const png = readFileSync(join(bundle.dir, capture?.screenshot ?? ""));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(await blackShare(png, boxes?.secret as Box)).toBeGreaterThan(0.95); // painted over (REDACTION_COLOR)
      expect(await blackShare(png, boxes?.invoice as Box)).toBeLessThan(0.5); // ordinary fields stay visible

      for (const file of files(bundle.dir)) expect(readFileSync(file).includes(SECRET), file).toBe(false);
    } finally {
      await kernel.dispose();
    }
  }, 60_000);
});
