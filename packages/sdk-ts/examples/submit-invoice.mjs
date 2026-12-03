// Library mode from any tool that can start a process, e.g. UiPath "Invoke Process" (PH1-T35):
//   node submit-invoice.mjs <portal-url> <invoice-number> <amount>
// Prints one JSON line on stdout and exits 0 on success, 1 on failure. The secret comes from the
// PORTAL_API_SECRET environment variable and never appears in the output.
// Tested by packages/sdk-ts/src/library.browser.test.ts.
/* global console, process */
import { secrets, web } from "@taskwright/sdk";

const [portal, invoice, amount] = process.argv.slice(2);

let page;
try {
  page = await web.open(portal);
  await page.locator("id=invoice-number").fill(invoice);
  await page.locator("id=invoice-amount").fill(amount);
  await page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"));
  await page.locator("role=button[name='Submit Invoice']").click();
  const status = page.locator("id=submission-status");
  await status.waitFor({ hasText: invoice });
  console.log(JSON.stringify({ ok: true, confirmation: await status.textContent() }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await page?.close(); // closes the browser too
}
