import { expect, test } from "@ottie-ai/playwright-test";
import { submitInvoice } from "./flows.js";

const portal = () => process.env["PORTAL_URL"] as string;

async function submissions(invoice: string): Promise<number> {
  const res = await fetch(new URL("/api/submissions", portal()));
  const { submissions } = (await res.json()) as { submissions: Array<{ invoiceNumber: string }> };
  return submissions.filter((s) => s.invoiceNumber === invoice).length;
}

test("plain Playwright and a durable Ottie flow in one test", async ({ page, ottie }) => {
  // Plain Playwright, unchanged.
  await page.goto(portal());
  await expect(page.getByRole("heading", { name: "Invoice Portal" })).toBeVisible();

  // An Ottie flow: journaled, secrets by reference, zero model calls.
  const outcome = await ottie.run(submitInvoice, { portal: portal(), invoice: "INV-PWT-1" });
  expect(outcome).toMatchObject({ status: "completed", result: expect.stringContaining("INV-PWT-1") });
  expect(await ottie.runtime.eventSummary(ottie.runId)).toMatchObject({ model_calls: 0 });
  expect(await submissions("INV-PWT-1")).toBe(1);
});

test.describe(() => {
  test.describe.configure({ retries: 1 });

  test("a Playwright retry resumes the run instead of repeating it", async ({ ottie }, testInfo) => {
    process.env["PWT_FAIL_ATTEMPT"] = String(testInfo.retry);
    const outcome = await ottie.run(submitInvoice, { portal: portal(), invoice: "INV-PWT-RETRY" });
    expect(outcome).toMatchObject({ status: "completed", resumed: true });
    // The first attempt submitted the invoice; the retry replayed that step from the journal.
    expect(await submissions("INV-PWT-RETRY")).toBe(1);
  });
});
