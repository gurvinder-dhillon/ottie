import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocatorTimeoutError, StrictModeViolationError, createLocator } from "@taskwright/locators";
import type { DriverProvider, SnapshotResult } from "@taskwright/protocol";
import { createPlaywrightProvider } from "./index.js";
import type { PlaywrightDriverProvider } from "./index.js";

// PH1-T30 (ADR-006 §3): web selectors resolve through Playwright's own locator engine, with a snapshot fallback for
// selectors Playwright has no equivalent for. Runs in the web-fixtures CI job (needs Chromium).

const PAGE = `<!doctype html><html><body>
  <main>
    <span id="email-label">Customer email</span>
    <input aria-labelledby="email-label" />
    <input type="password" aria-label="Password" />
    <button data-testid="save-btn">Save</button>
    <button hidden>Save draft</button>
    <button>Save draft</button>
    <p role="status">Ready</p>
    <div role="dialog" aria-label="Confirm"><button>OK</button></div>
    <button>Twin</button><button>Twin</button>
    <output id="clicks">0</output>
    <script>
      document.querySelector('[data-testid=save-btn]').addEventListener('click', () => {
        const out = document.getElementById('clicks'); out.textContent = String(Number(out.textContent) + 1);
      });
    </script>
  </main>
  ${Array.from({ length: 300 }, (_, i) => `<div class="filler"><span>row ${i}</span><a href="#${i}">link ${i}</a></div>`).join("")}
</body></html>`;

/** Wraps a driver to count snapshots, so a test can see whether a selector was pushed down. */
function counting(driver: PlaywrightDriverProvider): { driver: DriverProvider; snapshots: () => number } {
  let snapshots = 0;
  const wrapped: DriverProvider = Object.create(driver) as DriverProvider;
  wrapped.snapshot = async (...args: Parameters<DriverProvider["snapshot"]>): Promise<SnapshotResult> => {
    snapshots++;
    return driver.snapshot(...args);
  };
  return { driver: wrapped, snapshots: () => snapshots };
}

describe("@taskwright/provider-playwright locator pushdown (PH1-T30)", () => {
  let pushed: PlaywrightDriverProvider;
  let matched: PlaywrightDriverProvider;
  let pushedTarget: string;
  let matchedTarget: string;

  beforeAll(async () => {
    pushed = createPlaywrightProvider({ headless: true });
    matched = createPlaywrightProvider({ headless: true, pushdown: false });
    const url = `data:text/html,${encodeURIComponent(PAGE)}`;
    pushedTarget = (await pushed.openPage(url)).id;
    matchedTarget = (await matched.openPage(url)).id;
  }, 60_000);

  afterAll(async () => {
    await pushed?.dispose?.();
    await matched?.dispose?.();
  });

  it("resolves role, name and test-id selectors through Playwright, without taking a snapshot", async () => {
    expect(pushed.capabilities.nativeQueryPushdown).toBe(true);
    const { driver, snapshots } = counting(pushed);
    expect(await createLocator(driver, pushedTarget, "id=save-btn").click()).toMatchObject({ ok: true });
    expect(await createLocator(driver, pushedTarget, "role=button[name='Save']").click()).toMatchObject({ ok: true });
    expect(
      await createLocator(driver, pushedTarget, "role=dialog[name='Confirm'] >> role=button[name='OK']").count(),
    ).toBe(1);
    expect(snapshots()).toBe(0);
    const page = pushed.getPage(pushedTarget);
    expect(await page?.locator("#clicks").textContent()).toBe("2");
  });

  it("falls back to snapshot matching for selectors Playwright has no equivalent for", async () => {
    const { driver, snapshots } = counting(pushed);
    expect(await createLocator(driver, pushedTarget, "role=text[name~='Ready']").count()).toBe(1);
    expect(snapshots()).toBeGreaterThan(0);
  });

  it("uses Playwright's accessible names (aria-labelledby) and keeps secrets out of matched nodes", async () => {
    const { driver } = counting(pushed);
    const email = createLocator(driver, pushedTarget, "role=textbox[name='Customer email']");
    expect(await email.fill("ada@example.com")).toMatchObject({ ok: true });
    expect(await email.read("value")).toMatchObject({ ok: true, value: "ada@example.com" });
    const password = createLocator(driver, pushedTarget, "role=textbox[name='Password']");
    expect(await password.fill("hunter2-not-real")).toMatchObject({ ok: true });
    const nodes = await pushed.query?.(pushedTarget, password.parsed);
    expect(nodes?.[0]?.value).toBeUndefined();
    // Our own snapshot matcher never computed names from aria-labelledby: the reason to reuse Playwright's.
    expect(await createLocator(matched, matchedTarget, "role=textbox[name='Customer email']").count()).toBe(0);
  });

  it("keeps strict mode, and does not count hidden elements as matches (Playwright's rule)", async () => {
    const twins = createLocator(pushed, pushedTarget, "role=button[name='Twin']");
    await expect(twins.click({ timeoutMs: 300 })).rejects.toBeInstanceOf(StrictModeViolationError);
    // `<button hidden>Save draft</button>` is not a match, so the visible one is unambiguous.
    expect(await createLocator(pushed, pushedTarget, "role=button[name='Save draft']").count()).toBe(1);
  });

  it("benchmark: time per web action with and without pushdown", async () => {
    const run = async (driver: DriverProvider, target: string) => {
      const started = performance.now();
      for (let i = 0; i < 20; i++) {
        await createLocator(driver, target, "role=textbox[name='Password']").fill(`not-a-secret-${i}`);
        await createLocator(driver, target, "role=button[name='Save']").click();
      }
      return (performance.now() - started) / 40;
    };
    const withPushdown = await run(pushed, pushedTarget);
    const withSnapshots = await run(matched, matchedTarget);
    console.log(
      `[PH1-T30 benchmark] ms per action on a ~900-node page: pushdown ${withPushdown.toFixed(1)}, ` +
        `snapshot matching ${withSnapshots.toFixed(1)} (${(withSnapshots / withPushdown).toFixed(1)}x)`,
    );
    expect(withPushdown).toBeLessThan(withSnapshots);
  }, 120_000);

  it("pushes waitFor({ state, hasText }) down to Playwright's locator.waitFor without taking snapshots (PH1-T27)", async () => {
    const { driver, snapshots } = counting(pushed);
    const page = pushed.getPage(pushedTarget);
    expect(page).toBeDefined();

    // Schedule an async DOM update: text appears after 80ms, then hides after another 80ms.
    await page?.evaluate(() => {
      const box = document.createElement("div");
      box.id = "async-banner";
      box.textContent = "Working...";
      document.body.appendChild(box);
      setTimeout(() => {
        box.textContent = "Confirmed #99";
      }, 80);
      setTimeout(() => {
        box.hidden = true;
      }, 250);
    });

    const banner = createLocator(driver, pushedTarget, "id=async-banner", { timeoutMs: 2_000 });
    await banner.waitFor({ state: "visible", hasText: /Confirmed #\d+/ });
    await banner.waitFor({ state: "hidden" });
    expect(snapshots()).toBe(0);

    await expect(
      createLocator(driver, pushedTarget, "id=async-banner").waitFor({
        state: "visible",
        hasText: "Never arrives",
        timeoutMs: 120,
      }),
    ).rejects.toBeInstanceOf(LocatorTimeoutError);
  });
});
