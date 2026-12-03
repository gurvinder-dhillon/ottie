import { workflow, z } from "@taskwright/sdk";

const PORTAL_URL = "<portal>";
const DESKTOP_APP = "dev.taskwright.fixture.macos";
const SECRET_NAME = "PORTAL_API_SECRET";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `read` until it returns a string accepted by `ok`, or throws after `timeoutMs`. */
async function waitForText(read, ok, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  for (;;) {
    try {
      last = String(await read());
      if (ok(last)) return last;
    } catch {
      // element not there yet; keep polling
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for confirmation (last text: "${last}")`);
    await sleep(250);
  }
}

export default workflow({
  id: "finance.hybrid-submit-invoice",
  version: "1.0.0",
  description:
    "Submits an invoice on the web invoice portal, then records it in the macOS desktop app, returning both confirmations.",
  input: z.object({
    invoiceNumber: z.string().min(1),
    amount: z.coerce.number().nonnegative(),
  }),
  async run(ctx, input) {
    const amount = input.amount.toFixed(2);
    const secret = ctx.secrets.ref(SECRET_NAME);

    // --- Web portal ---------------------------------------------------------
    const page = await ctx.web.open(PORTAL_URL);
    const portalConfirmation = await ctx.step(
      "portal-submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoiceNumber);
        await page.locator("id=invoice-amount").fill(amount);
        await page.locator("id=api-secret").fill(secret);
        await page.locator("id=submit-invoice").click();
        return waitForText(
          () => page.locator("id=submission-status").textContent(),
          (text) => text.includes(input.invoiceNumber),
        );
      },
      {
        // The portal has no deduplication or lookup of past submissions, so an
        // interrupted submit must pause for a person instead of risking a duplicate.
        retry: "never",
        postCondition: (text) => text.startsWith("Recorded") && text.includes(input.invoiceNumber),
      },
    );

    // --- macOS desktop app --------------------------------------------------
    const app = await ctx.desktop.launch(DESKTOP_APP);
    const desktopConfirmation = await ctx.step(
      "desktop-record-invoice",
      async () => {
        await app.locator("role=textbox[name='Invoice Number']").fill(input.invoiceNumber);
        await app.locator("role=textbox[name='Amount']").fill(amount);
        await app.locator("role=textbox[name='API Secret']").fill(secret);
        await app.locator("role=button[name='Submit Invoice']").click();
        // The status label is the 4th static text in the window ("Ready" before submitting).
        const status = app.locator("role=text").nth(3);
        return waitForText(
          () => status.textContent(),
          (text) => text.startsWith(`Submitted: ${input.invoiceNumber} (`),
        );
      },
      {
        // The desktop app keeps no record that survives a relaunch, so it cannot
        // be checked; an interrupted submit pauses for a person.
        retry: "never",
        postCondition: (text) => text.startsWith(`Submitted: ${input.invoiceNumber} (${amount},`),
      },
    );

    return { invoiceNumber: input.invoiceNumber, amount, portalConfirmation, desktopConfirmation };
  },
});
