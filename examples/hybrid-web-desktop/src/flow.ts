// SPDX-License-Identifier: Apache-2.0
// The Phase 0 exit flow (PH0-T18, ADR-002 `examples/hybrid-web-desktop`): submit an invoice on the web fixture,
// then enter the portal's confirmation in the macOS fixture app. No model calls, durable, resumable after a crash.

import { workflow, z } from "@taskwright/sdk";

/** Test seam: `TASKWRIGHT_EXIT_KILL=checkpoint` makes the process SIGKILL itself inside the checkpoint step. */
function killPoint(name: string): void {
  if (process.env["TASKWRIGHT_EXIT_KILL"] === name) process.kill(process.pid, "SIGKILL");
}

interface Submission {
  readonly id: number;
  readonly invoiceNumber: string;
}

export const hybridInvoice = workflow({
  id: "phase0.hybrid-invoice",
  version: "1.0.0",
  description: "Submit an invoice on the web portal, then record the portal's confirmation in the desktop app.",
  input: z.object({
    portal: z.string().url(),
    invoice: z.string().min(1),
    amount: z.number().positive(),
    /** The desktop part needs macOS with the fixture app; Linux CI runs the web part only. */
    desktop: z.boolean().default(true),
    desktopApp: z.string().default("dev.taskwright.fixture.macos"),
  }),
  async run(ctx, input) {
    const portal = await ctx.web.open(input.portal);

    // State-changing: protected by a read-only check, so a crash after the click never submits twice (ADR-004).
    const confirmation = await ctx.step(
      "submit-to-portal",
      async () => {
        await portal.locator("id=invoice-number").fill(input.invoice);
        await portal.locator("id=invoice-amount").fill(input.amount.toFixed(2));
        await portal.locator("id=api-secret").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
        await portal.locator("role=button[name='Submit Invoice']").click();
        const status = portal.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoice });
        return String(await status.read());
      },
      {
        check: async () => {
          const res = await fetch(new URL("/api/submissions", input.portal));
          const { submissions } = (await res.json()) as { submissions: Submission[] };
          const done = submissions.find((s) => s.invoiceNumber === input.invoice);
          return done ? `Recorded #${done.id}: ${done.invoiceNumber}` : undefined;
        },
        postCondition: () => portal.locator("id=submission-status").isVisible(),
      },
    );

    // Read-only, so it simply runs again after a crash. The exit test kills the process here.
    const recorded = await ctx.step(
      "checkpoint",
      () => {
        killPoint("checkpoint");
        return confirmation.replace(/\s*\(.*\)$/, "");
      },
      { readOnly: true },
    );

    if (!input.desktop) return { portal: recorded, desktop: null };

    // Unprotected and state-changing: if this is ever interrupted, the run pauses for a person (ADR-004 §2.5).
    const app = await ctx.desktop.launch(input.desktopApp);
    const desktop = await ctx.step("enter-in-desktop-app", async () => {
      await app.locator("role=textbox[name='Invoice Number']").fill(input.invoice);
      await app.locator("role=textbox[name='Amount']").fill(input.amount.toFixed(2));
      await app.locator("role=textbox[name='API Secret']").fill(ctx.secrets.ref("PORTAL_API_SECRET"));
      await app.locator("role=button[name='Submit Invoice']").click();
      // On macOS a label's accessible name is its text, so wait for the confirmation text via waitFor.
      const status = app.locator("role=text[name~='Submitted:']");
      await status.waitFor({ hasText: input.invoice });
      return status.textContent();
    });

    return { portal: recorded, desktop };
  },
});
