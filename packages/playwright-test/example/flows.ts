// An Ottie flow, written once and used from Playwright tests.
import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const submitToPortal = step(
  "submit-invoice",
  async (page: WebPage, invoice: string) => {
    await page.locator("id=invoice-number").fill(invoice);
    await page.locator("id=invoice-amount").fill("120.00");
    await page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
    await page.locator("role=button[name='Submit Invoice']").click();
    return page.locator("id=submission-status").textContent();
  },
  { retry: "never" },
);

// Test seam for the retry example: fails the first attempt after the invoice was submitted.
const confirm = step(
  "confirm",
  () => {
    if (process.env["PWT_FAIL_ATTEMPT"] === "0") throw new Error("the first attempt fails after submitting");
    return "confirmed";
  },
  { readOnly: true },
);

export const submitInvoice = workflow(
  "example.submit-invoice",
  async (input) => {
    const page = await web.open(input.portal);
    const status = await submitToPortal(page, input.invoice);
    await confirm();
    return status;
  },
  { version: "1.0.0", input: z.object({ portal: z.string().url(), invoice: z.string() }) },
);
