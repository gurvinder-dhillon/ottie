// SPDX-License-Identifier: Apache-2.0
// E2 (PH1-T22): "mutated fixture UIs are recovered by rungs 1-2 with post-conditions passing". A lockfile is recorded
// on the original web fixture, then the same flow runs against each UI mutation. A recoverable mutation must complete
// with its heal accepted (its postCondition passed) and the portal receiving exactly the intended data; an
// unrecoverable one (ambiguous, removed) must never be healed onto another element.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, defineService } from "@taskwright/protocol";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import { createRuntime, journalExecutorPlugin, workflow, z } from "@taskwright/sdk";
import type { RunEvent, RunOutcome } from "@taskwright/sdk";
import { REPO_ROOT } from "./exit.js";

export interface WebFixture {
  readonly url: string;
  readonly submissions: Array<{ invoiceNumber: string; amount: string }>;
  close(): Promise<void>;
}

export async function startWebFixture(): Promise<WebFixture> {
  const mod = (await import(pathToFileURL(join(REPO_ROOT, "fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<WebFixture>;
  };
  return mod.startWebFixtureServer();
}

/** The mutations of fixtures/web and what must happen to each (see fixtures/web/server.mjs). */
export const MUTATIONS = [
  { variant: "renamed-id", expect: "healed", rung: 1 },
  { variant: "relabelled", expect: "healed", rung: 1 },
  { variant: "moved", expect: "healed", rung: 1 },
  { variant: "redesigned", expect: "healed", rung: 2 },
  { variant: "ambiguous", expect: "not-healed" },
  { variant: "removed", expect: "not-healed" },
] as const;

const invoice = workflow({
  id: "exit.invoice-entry",
  input: z.object({ url: z.string(), invoice: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.url);
    return ctx.step(
      "submit-invoice",
      async () => {
        await page.locator("id=invoice-number").fill(input.invoice);
        await page.locator("role=textbox[name='Amount']").fill("42.00");
        await page.locator("role=button[name='Submit Invoice']").click();
        const status = page.locator("id=submission-status");
        await status.waitFor({ hasText: input.invoice });
        return status.textContent();
      },
      // The post-condition decides whether a heal counts (ADR-005 §7).
      { postCondition: (text) => text.includes(input.invoice) },
    );
  },
});

export interface HealingCase {
  readonly outcome: RunOutcome;
  readonly heals: RunEvent[];
}

/** One TypeScript-SDK runtime per run, on a shared journal and lockfile in `dir`. */
export async function runInvoice(
  dir: string,
  url: string,
  runId: string,
  update = false,
): Promise<HealingCase> {
  const kernel = new TaskwrightKernel();
  try {
    await kernel.registerPlugin(
      definePlugin({ id: "s", provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => "" })] } }),
    );
    const driver = createPlaywrightProvider({ headless: true, secretResolver: kernel.createDriverSecretResolver() });
    await kernel.registerPlugin(definePlugin({ id: "playwright", provides: { driver } }));
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    const runtime = createRuntime({ kernel, project: "phase1-exit", environment: "exit" });
    const outcome = await runtime.run(invoice, { url, invoice: runId }, {
      runId,
      lockfile: { flowPath: join(dir, "invoice.flow.ts"), ...(update ? { update: true } : {}) },
    });
    const heals = (await runtime.events(runId)).filter((e) => e.type === "action.healed" || e.type.startsWith("heal."));
    return { outcome, heals };
  } finally {
    await kernel.dispose();
  }
}

export function tempDir(): { dir: string; done(): void } {
  const dir = mkdtempSync(join(tmpdir(), "tw-ph1-exit-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
