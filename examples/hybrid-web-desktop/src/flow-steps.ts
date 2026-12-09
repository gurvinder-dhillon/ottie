// SPDX-License-Identifier: Apache-2.0
// The Phase 0 exit flow (flow.ts) in the function style proposed by ADR-009 (#228): named steps as plain functions,
// no `ctx`. Same id, steps and guarantees; the exit tests run both files.

import { desktop, secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { DesktopApp, WebPage } from "@ottie-ai/sdk";

/** Test seam: `OTTIE_EXIT_KILL=checkpoint` makes the process SIGKILL itself inside the checkpoint step. */
function killPoint(name: string): void {
  if (process.env["OTTIE_EXIT_KILL"] === name) process.kill(process.pid, "SIGKILL");
}

const Input = z.object({
  portal: z.string().url(),
  invoice: z.string().min(1),
  amount: z.number().positive(),
  /** The desktop part needs macOS with the fixture app; Linux CI runs the web part only. */
  desktop: z.boolean().default(true),
  desktopApp: z.string().default("dev.taskwright.fixture.macos"),
});
type Input = z.output<typeof Input>;

/** Read-only: asks the portal's API whether this invoice was already submitted. */
async function findSubmission(portal: string, invoice: string): Promise<string | undefined> {
  const res = await fetch(new URL("/api/submissions", portal));
  const { submissions } = (await res.json()) as { submissions: { id: number; invoiceNumber: string }[] };
  const done = submissions.find((s) => s.invoiceNumber === invoice);
  return done ? `Recorded #${done.id}: ${done.invoiceNumber}` : undefined;
}

/** State-changing: protected by a read-only check, so a crash after the click never submits twice (ADR-004). */
const submitToPortal = step(
  "submit-to-portal",
  async (portal: WebPage, input: Input) => {
    await portal.locator("id=invoice-number").fill(input.invoice);
    await portal.locator("id=invoice-amount").fill(input.amount.toFixed(2));
    await portal.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
    await portal.locator("role=button[name='Submit Invoice']").click();
    const status = portal.locator("id=submission-status");
    await status.waitFor({ hasText: input.invoice });
    return String(await status.read());
  },
  {
    check: (_portal, input) => findSubmission(input.portal, input.invoice),
    postCondition: (_result, portal) => portal.locator("id=submission-status").isVisible(),
  },
);

/** Read-only, so it simply runs again after a crash. The exit test kills the process here. */
const checkpoint = step(
  "checkpoint",
  (confirmation: string) => {
    killPoint("checkpoint");
    return confirmation.replace(/\s*\(.*\)$/, "");
  },
  { readOnly: true },
);

/** Unprotected and state-changing: if this is ever interrupted, the run pauses for a person (ADR-004 §2.5). */
const enterInDesktopApp = step("enter-in-desktop-app", async (app: DesktopApp, input: Input) => {
  await app.locator("id=invoice-number").fill(input.invoice);
  await app.locator("id=invoice-amount").fill(input.amount.toFixed(2));
  await app.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));
  await app.locator("id=submit-invoice").click();
  const status = app.locator("id=submission-status");
  await status.waitFor({ hasText: input.invoice });
  return status.textContent();
});

export const hybridInvoice = workflow(
  "phase0.hybrid-invoice",
  async (input) => {
    const portal = await web.open(input.portal);
    const recorded = await checkpoint(await submitToPortal(portal, input));
    if (!input.desktop) return { portal: recorded, desktop: null };

    const app = await desktop.launch(input.desktopApp);
    return { portal: recorded, desktop: await enterInDesktopApp(app, input) };
  },
  {
    version: "1.0.0",
    description: "Submit an invoice on the web portal, then record the portal's confirmation in the desktop app.",
    input: Input,
  },
);
