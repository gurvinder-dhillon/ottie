// A sample Playwright Test project that uses the `taskwright` fixture (PH1-T33). Run: npx playwright test -c example
import { defineConfig } from "@playwright/test";

// Secrets reach flows only by reference; the env secrets plugin resolves them in the driver.
process.env["PORTAL_API_SECRET"] ??= "pwt-example-secret-not-real";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  globalSetup: "./global-setup.ts",
  outputDir: process.env["PWT_OUTPUT_DIR"] ?? "test-results",
  workers: 1,
  use: { headless: true },
});
