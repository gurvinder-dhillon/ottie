import { execFile, execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocatorTimeoutError } from "@ottie-ai/locators";
import { secrets, web } from "./index.js";

// PH1-T35 library mode in a real browser (the ci job's browser steps): no kernel, journal or config in the caller's code,
// the browser is closed afterwards, and secrets stay out of output and errors.

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; amount: string; apiSecret: string }>;
  close(): Promise<void>;
}

const SECRET = "tw-library-browser-secret-8d02c4";
const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;

/** Processes started by this test process (the browser is one while it is open). */
function children(): number[] {
  try {
    return execFileSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" })
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
});

afterAll(async () => {
  await fixture?.close();
});

describe("@ottie-ai/sdk library mode in Chromium (PH1-T35)", () => {
  it("fills and reads the web fixture with `await using`, then leaves no browser running", async () => {
    const before = children();
    process.env["PORTAL_API_SECRET"] = SECRET;
    try {
      await using page = await web.open(fixture.url);
      expect(children().length).toBeGreaterThan(before.length); // the browser is running
      await page.locator("id=invoice-number").fill("INV-LIB-1");
      await page.locator("id=invoice-amount").fill("12.50");
      await page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"));
      await page.locator("role=button[name='Submit Invoice']").click();
      const status = page.locator("id=submission-status");
      await status.waitFor({ hasText: "INV-LIB-1" });
      expect(await status.textContent()).toContain("INV-LIB-1");

      // An error that mentions the secret is masked once the driver has resolved it (Threat Model T1).
      const error = await page
        .locator(`role=button[name='${SECRET}']`)
        .click({ timeoutMs: 200 })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(LocatorTimeoutError);
      expect((error as Error).message).not.toContain(SECRET);
    } finally {
      delete process.env["PORTAL_API_SECRET"];
    }
    expect(children()).toEqual(before);
    expect(fixture.submissions).toContainEqual(
      expect.objectContaining({ invoiceNumber: "INV-LIB-1", amount: "12.50", apiSecret: SECRET }),
    );
  }, 60_000);

  it("runs the UiPath example as a process: one JSON line, exit code 0, no secret in the output", async () => {
    const script = resolve(here, "../examples/submit-invoice.mjs");
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [script, fixture.url, "INV-LIB-2", "40.00"],
      {
        env: { ...process.env, PORTAL_API_SECRET: SECRET },
        timeout: 60_000,
      },
    );
    const result = JSON.parse(stdout.trim()) as { ok: boolean; confirmation: string };
    expect(result).toMatchObject({ ok: true });
    expect(result.confirmation).toContain("INV-LIB-2");
    expect(stdout + stderr).not.toContain(SECRET);
    expect(fixture.submissions).toContainEqual(
      expect.objectContaining({ invoiceNumber: "INV-LIB-2", apiSecret: SECRET }),
    );
  }, 60_000);

  it("reports a failure as JSON with exit code 1 and still closes the browser", async () => {
    const script = resolve(here, "../examples/submit-invoice.mjs");
    const failed = await promisify(execFile)(process.execPath, [script, `${fixture.url}/missing`, "INV-LIB-3", "1"], {
      env: { ...process.env, PORTAL_API_SECRET: SECRET },
      timeout: 60_000, // the process only exits once the browser is closed
    }).catch((e: { code: number; stdout: string }) => e);
    expect("code" in failed && failed.code).toBe(1);
    expect(JSON.parse(failed.stdout.trim())).toMatchObject({ ok: false });
    expect(failed.stdout).not.toContain(SECRET);
  }, 90_000);
});
