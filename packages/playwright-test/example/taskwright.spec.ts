import { expect, test } from "@taskwright/playwright-test";
import { submitInvoice } from "./flows.js";

const portal = () => process.env["PORTAL_URL"] as string;

async function submissions(invoice: string): Promise<number> {
  const res = await fetch(new URL("/api/submissions", portal()));
  const { submissions } = (await res.json()) as { submissions: Array<{ invoiceNumber: string }> };
  return submissions.filter((s) => s.invoiceNumber === invoice).length;
}

test("plain Playwright and a durable Taskwright flow in one test", async ({ page, taskwright }) => {
  // Plain Playwright, unchanged.
  await page.goto(portal());
  await expect(page.getByRole("heading", { name: "Invoice Portal" })).toBeVisible();

  // A Taskwright flow: journaled, secrets by reference, zero model calls.
  const outcome = await taskwright.run(submitInvoice, { portal: portal(), invoice: "INV-PWT-1" });
  expect(outcome).toMatchObject({ status: "completed", result: expect.stringContaining("INV-PWT-1") });
  expect(await taskwright.runtime.eventSummary(taskwright.runId)).toMatchObject({ model_calls: 0 });
  expect(await submissions("INV-PWT-1")).toBe(1);
});

test.describe(() => {
  test.describe.configure({ retries: 1 });

  test("a Playwright retry resumes the run instead of repeating it", async ({ taskwright }, testInfo) => {
    process.env["PWT_FAIL_ATTEMPT"] = String(testInfo.retry);
    const outcome = await taskwright.run(submitInvoice, { portal: portal(), invoice: "INV-PWT-RETRY" });
    expect(outcome).toMatchObject({ status: "completed", resumed: true });
    // The first attempt submitted the invoice; the retry replayed that step from the journal.
    expect(await submissions("INV-PWT-RETRY")).toBe(1);
  });
});
