import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { pixelAt, pngSize } from "@taskwright/imaging";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { Rect } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { createRuntime, journalExecutorPlugin, workflow, z } from "./index.js";

// PH1-T07 end to end in a real browser: a flow fills and submits the web fixture with coordinate actions only (a
// secret included), and takes screenshots in which the secret's field and a masked element are painted over.

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const SECRET = "tw-coordinates-secret-77ab";
const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;
let dir: string;

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  dir = mkdtempSync(join(tmpdir(), "tw-sdk-coordinates-"));
});

afterAll(async () => {
  await fixture?.close();
  rmSync(dir, { recursive: true, force: true });
});

const centre = (b: Rect | undefined, what = "element") => {
  if (!b) throw new Error(`the driver reported no bounds for the ${what}`);
  return { x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) };
};

interface Shots {
  region: Rect;
  form: Uint8Array;
  page: Uint8Array;
  boxes: Record<string, Rect>;
}
let shots: Shots | undefined;

const byCoordinates = workflow({
  id: "finance.submit-by-coordinates",
  input: z.object({ portal: z.string().url(), invoice: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step("submit", async () => {
      // Where things are: in a UI with no accessibility tree these points would come from a picture of the screen.
      // Each point is measured right before its action, so a layout change in between cannot misdirect a click.
      const boxes: Record<string, Rect> = {};
      const at = async (id: string) => {
        const box = await page.locator(`id=${id}`).boundingBox();
        if (box) boxes[id] = box;
        return centre(box, id);
      };
      const n = await at("invoice-number");
      await page.typeAt(n.x, n.y, input.invoice);
      // A secret typed into an ordinary text field: the driver must hide that field in screenshots too.
      const a = await at("invoice-amount");
      await page.typeAt(a.x, a.y, ctx.secrets.ref("PORTAL_API_SECRET"));
      const s = await at("api-secret");
      await page.typeAt(s.x, s.y, ctx.secrets.ref("PORTAL_API_SECRET"));
      await at("department");

      // The region around the fields, from their real bounds: fonts, and so the layout, differ between macOS and Linux.
      const all = Object.values(boxes);
      const right = Math.ceil(Math.max(...all.map((b) => b.x + b.w)) + 10);
      const bottom = Math.ceil(Math.max(...all.map((b) => b.y + b.h)) + 10);
      const form: Rect = { x: 0, y: 0, w: right, h: bottom };
      shots = {
        region: form,
        form: await page.screenshot({ region: form, mask: [page.locator("id=invoice-number")] }),
        page: await page.screenshot(),
        boxes,
      };
      const b = centre(
        (await page.locator("role=button[name='Submit Invoice']").boundingBox()) ?? undefined,
        "Submit button",
      );
      await page.clickAt(b.x, b.y);
      return String(await page.locator("role=text[name='Invoice Submitted']").read());
    });
  },
});

describe("@taskwright/sdk coordinate actions and screenshots in a real browser (PH1-T07)", () => {
  it("submits with clicks and typing at points, and hides secrets and masked elements in screenshots", async () => {
    const kernel = new TaskwrightKernel();
    try {
      await kernel.registerPlugin(
        definePlugin({
          id: "test-secrets",
          provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => SECRET })] },
        }),
      );
      const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
      await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver } }));
      const db = join(dir, "journal.db");
      await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
      const runtime = createRuntime({ kernel });

      const outcome = await runtime.run(byCoordinates, { portal: fixture.url, invoice: "INV-XY-1" }, { runId: "xy-1" });
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: "completed", result: "Invoice Submitted" });
      expect(fixture.submissions).toHaveLength(1);
      expect(fixture.submissions[0]).toMatchObject({ invoiceNumber: "INV-XY-1", amount: SECRET, apiSecret: SECRET });

      const { region, form, page, boxes } = shots as Shots;
      expect(pngSize(form)).toEqual({ width: region.w, height: region.h }); // the region, at one pixel per CSS pixel
      const black = [0, 0, 0, 255];
      const at = (png: Uint8Array, b: Rect | undefined) => {
        const c = centre(b);
        return pixelAt(png, c.x, c.y);
      };
      // The masked element and both fields that received the secret are painted over; an untouched field is not.
      expect(at(form, boxes["invoice-number"])).toEqual(black);
      expect(at(form, boxes["invoice-amount"])).toEqual(black);
      expect(at(form, boxes["api-secret"])).toEqual(black);
      expect(at(page, boxes["invoice-amount"])).toEqual(black);
      expect(at(page, boxes["invoice-number"])).not.toEqual(black); // masked only where the flow asked for it
      expect(at(form, boxes["department"])).not.toEqual(black);

      // Each action is a run event at its point, with the flow's line; the secret is nowhere.
      const events = await runtime.events("xy-1");
      const actions = events.filter((e) => e.type === "action.completed" && e.selector?.startsWith("@("));
      expect(actions.map((e) => e.action)).toEqual(["type", "type", "type", "click"]);
      expect(actions.every((e) => e.location?.includes("coordinates.browser.test.ts:"))).toBe(true);
      expect(JSON.stringify(events)).not.toContain(SECRET);
      expect(JSON.stringify(driver.events)).not.toContain(SECRET);
      expect(["", "-wal"].some((s) => existsSync(db + s) && readFileSync(db + s).includes(SECRET))).toBe(false);
    } finally {
      await kernel.dispose();
    }
  }, 60_000);

  it("refuses coordinate actions on a driver without them, and screenshots it cannot redact", async () => {
    const kernel = new TaskwrightKernel();
    try {
      const real = createPlaywrightProvider({ headless: true, secretResolver: { resolve: async () => SECRET } });
      // The same driver, minus coordinate actions and redaction, as a community driver might be.
      const limited = Object.assign(Object.create(real) as typeof real, {
        capabilities: { ...real.capabilities, coordinateActions: false, redactedScreenshots: false },
      });
      await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver: limited } }));
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "limited.db") }));
      const runtime = createRuntime({ kernel });
      const flow = workflow({
        id: "t.limited",
        input: z.object({ portal: z.string() }),
        async run(ctx, input) {
          const page = await ctx.web.open(input.portal);
          const errors: string[] = [];
          await page.clickAt(5, 5).catch((e: Error) => errors.push(e.message));
          await page.screenshot(); // fine before any secret
          await ctx.step("secret", async () => {
            await page.locator("id=api-secret").fill(ctx.secrets.ref("S"));
            return "ok";
          });
          await page.screenshot().catch((e: Error) => errors.push(e.message));
          return errors;
        },
      });
      const outcome = await runtime.run(flow, { portal: fixture.url }, { runId: "limited-1" });
      expect(outcome.status).toBe("completed");
      const errors = outcome.status === "completed" ? (outcome.result as string[]) : [];
      expect(errors[0]).toContain("UNSUPPORTED_ACTION");
      expect(errors[1]).toContain("cannot hide it in a screenshot");
    } finally {
      await kernel.dispose();
    }
  }, 60_000);

  it("never types a secret after a click that navigates or lands on something that is not a text field", async () => {
    const driver = createPlaywrightProvider({ headless: true, secretResolver: { resolve: async () => SECRET } });
    try {
      const perform = driver.performAt?.bind(driver);
      if (!perform) throw new Error("the Playwright driver has no performAt");
      const target = await driver.openPage(fixture.url);
      const { root } = await driver.snapshot(target.id);
      const find = (id: string) => {
        const stack = [root];
        while (stack.length > 0) {
          const node = stack.pop();
          if (node?.automationId === id) return node.bounds;
          stack.push(...(node?.children ?? []));
        }
        return undefined;
      };
      const before = fixture.submissions.length;
      // The Submit button: the click submits the form, so the page navigates and nothing may be typed.
      const submit = centre(find("submit-invoice"), "Submit button");
      const res = await perform(target.id, { kind: "type", ...submit, text: { $secret: "S" } });
      expect(res.ok).toBe(false);
      expect(res.ok === false && res.error.code).toBe("ELEMENT_NOT_ACTIONABLE");
      expect(res.ok === false && res.error.message).toContain("nothing was typed");
      // Whatever the click submitted, the secret was never typed anywhere.
      expect(fixture.submissions.slice(before).some((s) => JSON.stringify(s).includes(SECRET))).toBe(false);

      // A checkbox takes focus but no text: refused, nothing typed.
      const page2 = await driver.openPage(fixture.url);
      const { root: root2 } = await driver.snapshot(page2.id);
      const stack = [root2];
      let box: Rect | undefined;
      while (stack.length > 0 && !box) {
        const node = stack.pop();
        if (node?.automationId === "auto-approve") box = node.bounds;
        stack.push(...(node?.children ?? []));
      }
      const res2 = await perform(page2.id, {
        kind: "type",
        ...centre(box, "checkbox"),
        text: { $secret: "S" },
      });
      expect(res2.ok === false && res2.error.message).toContain("no text field has focus");
      expect(JSON.stringify(driver.events)).not.toContain(SECRET);
    } finally {
      await driver.dispose?.();
    }
  }, 60_000);
});
