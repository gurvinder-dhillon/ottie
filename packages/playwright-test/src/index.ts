// SPDX-License-Identifier: Apache-2.0
// Ottie inside Playwright Test (PH1-T33). A thin fixture over `@playwright/test` (ADR-006 §11): it creates a
// kernel with the journal, environment secrets and a Playwright driver bound to the test's own browser, and runs
// Ottie flows from a test. Each test journals its run under a stable id, so a Playwright retry RESUMES the run
// from its last completed step instead of repeating side effects.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test as base } from "@playwright/test";
import type { TestInfo } from "@playwright/test";
import { OttieKernel } from "@ottie-ai/core";
import { createPlaywrightProvider } from "@ottie-ai/provider-playwright";
import { createRuntime, journalExecutorPlugin } from "@ottie-ai/sdk";
import type { Json, RunOutcome, Runtime, Workflow, z } from "@ottie-ai/sdk";
import { createEnvSecretsPlugin } from "@ottie-ai/secrets-env";
import { definePlugin } from "@ottie-ai/protocol";

export { expect } from "@playwright/test";

export interface TaskwrightFixture {
  /** The kernel: load more plugins here, for example the agent-desktop driver for desktop steps. */
  readonly kernel: OttieKernel;
  readonly runtime: Runtime;
  /** The run id this test uses by default; the same on every retry of the test. */
  readonly runId: string;
  /** Runs (or, on a retry, resumes) `flow` with this test's run id and a `test` trigger. */
  run<I extends z.ZodType, O extends Json>(
    flow: Workflow<I, O>,
    input: z.input<I>,
    options?: { readonly runId?: string },
  ): Promise<RunOutcome<O>>;
}

/** Stable across retries of one test (the test id does not change between attempts). */
function runIdFor(testInfo: TestInfo): string {
  return `pwt-${testInfo.testId}`;
}

export const test = base.extend<{ ottie: TaskwrightFixture }>({
  ottie: async ({ browser }, use, testInfo) => {
    const kernel = new OttieKernel();
    try {
      await kernel.registerPlugin(createEnvSecretsPlugin());
      const driver = createPlaywrightProvider({ browser, secretResolver: kernel.createDriverSecretResolver() });
      await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver } }));
      // One journal per project, outside the per-attempt output folder, so retries find the run.
      const journalDir = join(testInfo.project.outputDir, ".ottie");
      mkdirSync(journalDir, { recursive: true });
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(journalDir, "journal.db") }));
      const runtime = createRuntime({
        kernel,
        project: (testInfo.project.name || "playwright-test").toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
        environment: "test",
      });
      const runId = runIdFor(testInfo);
      await use({
        kernel,
        runtime,
        runId,
        run: (flow, input, options) =>
          runtime.run(flow, input, {
            runId: options?.runId ?? runId,
            trigger: { kind: "test", id: testInfo.titlePath.join(" > ").slice(0, 200) },
          }),
      });
    } finally {
      await kernel.dispose();
    }
  },
});
