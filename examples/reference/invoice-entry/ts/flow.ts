// SPDX-License-Identifier: Apache-2.0
// Reference automation #1 (TypeScript): invoice-entry workflow definition.

import { workflow, z } from "@taskwright/sdk";

export const invoiceEntryFlow = workflow({
  id: "ref.invoice-entry",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), invoice: z.string().min(1), amount: z.string().min(1) }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    return ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("role=textbox[name='Amount']").fill(input.amount);
        await page.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await page.locator("role=button[name='Submit Invoice']").click();
        const status = page.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoice });
        return { confirmation: await status.textContent() };
      },
      { postCondition: (res) => res.confirmation.includes(input.invoice) },
    );
  },
});

export default invoiceEntryFlow;
