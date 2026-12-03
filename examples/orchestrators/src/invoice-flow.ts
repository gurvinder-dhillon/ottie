// SPDX-License-Identifier: Apache-2.0
// Shared web invoice flow and library-mode helper used by all orchestrator examples (PH1-T36).

import { secrets, web, workflow, z } from "@taskwright/sdk";

export const InvoiceInputSchema = z.object({
  portal: z.string().url(),
  invoice: z.string().min(1),
  amount: z.number().positive(),
});

export type InvoiceInput = z.infer<typeof InvoiceInputSchema>;

/** Durable Taskwright flow: submits an invoice on the portal with blind secret injection and a post-condition. */
export const submitInvoiceFlow = workflow({
  id: "orchestrators.submit-invoice",
  version: "1.0.0",
  description: "Submit an invoice on the web portal with blind secret injection.",
  input: InvoiceInputSchema,
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const confirmation = await ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("id=invoice-amount").fill(input.amount.toFixed(2));
        await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await page.locator("role=button[name='Submit Invoice']").click();
        const status = page.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoice });
        return String(await status.read());
      },
      {
        postCondition: () => page.locator("id=submission-status").isVisible(),
      },
    );
    return { invoice: input.invoice, confirmation };
  },
});

/** Library-mode equivalent (no kernel or journal): useful when the calling orchestrator owns retries. */
export async function submitInvoiceLibrary(input: InvoiceInput): Promise<{ invoice: string; confirmation: string }> {
  const page = await web.open(input.portal);
  try {
    await page.locator("id=invoice-number").fill(input.invoice);
    await page.locator("id=invoice-amount").fill(input.amount.toFixed(2));
    await page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"));
    await page.locator("role=button[name='Submit Invoice']").click();
    const status = page.locator("id=submission-status");
    await status.waitFor({ hasText: input.invoice });
    return { invoice: input.invoice, confirmation: await status.textContent() };
  } finally {
    await page.close();
  }
}
