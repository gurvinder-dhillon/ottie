import { desktop, secret, step, web, workflow, z } from "@ottie-ai/sdk";

const PORTAL_URL = "<portal>";
const DESKTOP_APP = "dev.taskwright.fixture.macos";

const Input = z.object({
  invoiceNumber: z.string().min(1),
  amount: z.coerce.number().positive(),
});

// Portal: fill the form and submit it once. A submission must never happen twice,
// so an interrupted run pauses for a person instead of submitting again.
const submitPortalInvoice = step(
  "submit-portal-invoice",
  async (page, input) => {
    await page.locator("id=invoice-number").fill(input.invoiceNumber);
    await page.locator("id=invoice-amount").fill(input.amount.toFixed(2));
    await page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
    await page.locator("id=submit-invoice").click();
    return true;
  },
  { retry: "never" },
);

// Portal: read the confirmation. Read-only, so it is safe to run again.
const readPortalConfirmation = step(
  "read-portal-confirmation",
  async (page, input) => {
    const status = page.locator("id=submission-status");
    await status.waitFor({ hasText: input.invoiceNumber });
    return (await status.textContent()).trim();
  },
  { readOnly: true, postCondition: (text, _page, input) => text.includes(input.invoiceNumber) },
);

// Desktop app: fill the same values and submit once.
const submitDesktopInvoice = step(
  "submit-desktop-invoice",
  async (app, input) => {
    await app.locator("id=invoice-number").fill(input.invoiceNumber);
    await app.locator("id=invoice-amount").fill(input.amount.toFixed(2));
    await app.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
    await app.locator("id=submit-invoice").click();
    return true;
  },
  { retry: "never" },
);

// Desktop app: read the confirmation. Read-only.
const readDesktopConfirmation = step(
  "read-desktop-confirmation",
  async (app, input) => {
    const status = app.locator("id=submission-status");
    await status.waitFor({ hasText: input.invoiceNumber });
    return (await status.textContent()).trim();
  },
  { readOnly: true, postCondition: (text, _app, input) => text.includes(input.invoiceNumber) },
);

export default workflow(
  "finance.hybrid-invoice",
  async (input) => {
    const page = await web.open(PORTAL_URL);
    await submitPortalInvoice(page, input);
    const portalConfirmation = await readPortalConfirmation(page, input);

    const app = await desktop.launch(DESKTOP_APP);
    await submitDesktopInvoice(app, input);
    const desktopConfirmation = await readDesktopConfirmation(app, input);

    return { portalConfirmation, desktopConfirmation };
  },
  { input: Input },
);
