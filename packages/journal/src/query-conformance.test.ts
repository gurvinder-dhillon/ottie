import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor, journalExecutorPlugin, runExecutorQueryConformance } from "./index.js";

describe("runExecutorQueryConformance (PH1-T24)", () => {
  it("passes against the default SQLite journal executor plugin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taskwright-query-conformance-"));
    let currentTime = new Date("2026-04-01T00:00:00.000Z");

    const result = await runExecutorQueryConformance(async () => {
      const kernel = new TaskwrightKernel();
      await kernel.registerPlugin(
        journalExecutorPlugin({
          path: join(dir, "journal.db"),
          now: () => currentTime,
        }),
      );
      return {
        executor: getExecutor(kernel.services),
        setClock: (iso) => {
          currentTime = new Date(iso);
        },
        cleanup: async () => {
          await kernel.dispose();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    });

    expect(result.checks.length).toBeGreaterThanOrEqual(12);
  });
});
