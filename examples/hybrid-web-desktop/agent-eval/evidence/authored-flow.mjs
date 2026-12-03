import { workflow, z } from "@taskwright/sdk";

const PORTAL_URL = "<portal>";
const DESKTOP_APP = "dev.taskwright.fixture.macos";
const SECRET_NAME = "PORTAL_API_SECRET";

/** Reads the portal's confirmation if it is showing one for this invoice; undefined otherwise. */
async function readPortalConfirmation(page, invoiceNumber) {
  const status = page.locator("id=submission-status");
  if (!(await status.isVisible())) return undefined;
  const text = (await status.textContent()).trim();
  return text.includes(invoiceNumber) ? text : undefined;
}

/** Finds the desktop status label ("Submitted: <invoice> (...)") for this invoice; undefined otherwise. */
async function readDesktopConfirmation(app, invoiceNumber) {
  const labels = app.locator("role=text");
  const count = await labels.count();
  for (let i = 0; i < count; i++) {
    const text = (await labels.nth(i).textContent({ timeoutMs: 2000 }).catch(() => "")).trim();
    if (text.startsWith("Submitted:") && text.includes(invoiceNumber)) return text;
  }
  return undefined;
}

export default workflow({
  id: "finance.hybrid-submit-invoice",
  version: "1.0.0",
  description: "Submit an invoice on the web portal, then record it in the macOS desktop app.",
  input: z.object({
    invoiceNumber: z.string().min(1),
    amount: z.number().nonnegative(),
  }),
  async run(ctx, input) {
    const { invoiceNumber } = input;
    const amount = input.amount.toFixed(2);

    // --- Web portal ---
    const page = await ctx.web.open(PORTAL_URL);
    const portalConfirmation = await ctx.step(
      "portal-submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(invoiceNumber);
        await page.locator("id=invoice-amount").fill(amount);
        await page.locator("id=api-secret").fill(ctx.secrets.ref(SECRET_NAME));
        await page.locator("id=submit-invoice").click();
        const status = page.locator("id=submission-status");
        return (await status.textContent()).trim();
      },
      {
        check: () => readPortalConfirmation(page, invoiceNumber),
        postCondition: (text) => text.includes(invoiceNumber),
      },
    );

    // --- macOS desktop app ---
    const app = await ctx.desktop.launch(DESKTOP_APP);
    const desktopConfirmation = await ctx.step(
      "desktop-record-invoice",
      async () => {
        await app.locator("role=textbox[name='Invoice Number']").fill(invoiceNumber);
        await app.locator("role=textbox[name='Amount']").fill(amount);
        await app.locator("role=textbox[name='API Secret']").fill(ctx.secrets.ref(SECRET_NAME));
        await app.locator("role=button[name='Submit Invoice']").click();
        // Wait (briefly) for the status label to change to the submission confirmation.
        for (let attempt = 0; attempt < 20; attempt++) {
          const text = await readDesktopConfirmation(app, invoiceNumber);
          if (text) return text;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        throw new Error(`desktop app did not confirm invoice ${invoiceNumber}`);
      },
      {
        check: () => readDesktopConfirmation(app, invoiceNumber),
        postCondition: (text) => text.startsWith("Submitted:") && text.includes(invoiceNumber),
      },
    );

    return { invoiceNumber, amount, portalConfirmation, desktopConfirmation };
  },
});
