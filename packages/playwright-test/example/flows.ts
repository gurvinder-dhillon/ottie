// A Taskwright flow, written once and used from Playwright tests.
import { workflow, z } from "@taskwright/sdk";

export const submitInvoice = workflow({
  id: "example.submit-invoice",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), invoice: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const status = await ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("id=invoice-amount").fill("120.00");
        await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await page.locator("role=button[name='Submit Invoice']").click();
        return page.locator("id=submission-status").textContent();
      },
      { retry: "never" },
    );
    // Test seam for the retry example: fails the first attempt after the invoice was submitted.
    await ctx.step(
      "confirm",
      () => {
        if (process.env["PWT_FAIL_ATTEMPT"] === "0") throw new Error("the first attempt fails after submitting");
        return "confirmed";
      },
      { readOnly: true },
    );
    return status;
  },
});
