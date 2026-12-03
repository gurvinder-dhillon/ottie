import { workflow, z } from "@taskwright/sdk";

const PORTAL_URL = "<portal>";
const DESKTOP_APP = "dev.taskwright.fixture.macos";

export default workflow({
  id: "finance.hybrid-invoice",
  input: z.object({
    invoiceNumber: z.string().min(1),
    amount: z.number().nonnegative(),
  }),
  async run(ctx, input) {
    const amount = input.amount.toFixed(2);

    // 1. Web portal: submit and read the confirmation in one step, so the journaled
    //    result is the confirmation itself. The portal has no per-invoice lookup and no
    //    known deduplication, so an interrupted submit pauses for a person instead of
    //    risking a second submission.
    const page = await ctx.web.open(PORTAL_URL);
    const portalConfirmation = await ctx.step(
      "portal-submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoiceNumber);
        await page.locator("id=invoice-amount").fill(amount);
        await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await page.locator("id=submit-invoice").click();
        const status = page.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoiceNumber, timeoutMs: 10_000 });
        return ((await status.textContent()) ?? "").trim();
      },
      {
        retry: "never",
        postCondition: (text) => text.includes(input.invoiceNumber),
      },
    );

    // 2. Desktop app: record the same invoice. The check reads the status label first.
    //    If it already shows this invoice as submitted, the step returns that text and
    //    does not submit again.
    const app = await ctx.desktop.launch(DESKTOP_APP);
    // The status label has no id; it is the 4th static text in the window
    // (after the "Invoice Number", "Amount" and "API Secret" labels).
    const status = app.locator("role=text").nth(3);
    const desktopSubmitted = (text) =>
      typeof text === "string" &&
      text.includes(`Submitted: ${input.invoiceNumber} (${amount}`) &&
      text.includes("secret-set");

    const desktopConfirmation = await ctx.step(
      "desktop-submit-invoice",
      async () => {
        await app.locator("role=textbox[name='Invoice Number']").fill(input.invoiceNumber);
        await app.locator("role=textbox[name='Amount']").fill(amount);
        await app.locator("role=textbox[name='API Secret']").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await app.locator("role=button[name='Submit Invoice']").click();
        await status.waitFor({ hasText: `Submitted: ${input.invoiceNumber}`, timeoutMs: 10_000 });
        return ((await status.textContent()) ?? "").trim();
      },
      {
        check: async () => {
          try {
            const text = ((await status.textContent()) ?? "").trim();
            return desktopSubmitted(text) ? text : undefined;
          } catch {
            return undefined;
          }
        },
        postCondition: desktopSubmitted,
      },
    );

    return { portalConfirmation, desktopConfirmation };
  },
});
