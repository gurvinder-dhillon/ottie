import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { StdioPluginHost, TaskwrightKernel, computeFileSha256 } from "@taskwright/core";
import { definePlugin } from "@taskwright/protocol";
import type { UiNode } from "@taskwright/protocol";
import { MOCK_TARGET, MOCK_UNHANDLED_TARGET, createMockDriver, formatTckReport, runProviderTck } from "@taskwright/provider-tck";
import type { TckAdapter, TckReport } from "@taskwright/provider-tck";

// Phase 0 exit check: "The reference Python plugin and the in-process mock pass the same TCK."

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function refOf(root: UiNode, role: UiNode["role"], name: string): string | undefined {
  const stack: UiNode[] = [root];
  while (stack.length) {
    const node = stack.pop() as UiNode;
    if (node.role === role && node.name === name) return node.ref;
    stack.push(...(node.children ?? []));
  }
  return undefined;
}

const inProcessMock: TckAdapter = {
  name: "in-process mock (@taskwright/provider-tck)",
  host: "in-process",
  async setup() {
    const kernel = new TaskwrightKernel();
    await kernel.registerPlugin(definePlugin({ id: "tck-mock", provides: { driver: createMockDriver() } }));
    const provider = kernel.getDriver("tck-mock");
    if (!provider) throw new Error("mock driver not registered");
    return {
      provider,
      target: MOCK_TARGET,
      unhandledTarget: MOCK_UNHANDLED_TARGET,
      fillCase: { findRef: (root) => refOf(root, "textbox", "Message"), value: "hello from the exit test" },
      staleRefCase: {
        findTargetRef: (root) => refOf(root, "button", "Save"),
        async invalidate(drv, targetId, root) {
          const save = refOf(root, "button", "Save");
          if (!save) throw new Error("Save button not found");
          await drv.perform(targetId, save, { kind: "click" });
        },
      },
      cleanup: () => kernel.dispose(),
    };
  },
};

const pythonPlugin: TckAdapter = {
  name: "reference Python stdio plugin (examples/python-plugin)",
  host: "stdio",
  async setup() {
    const script = join(repoRoot, "examples", "python-plugin", "plugin.py");
    const helper = join(repoRoot, "python", "taskwright-plugin", "src");
    const kernel = new TaskwrightKernel();
    const loaded = await kernel.loadPluginFromConfig(
      {
        id: "python-fixture-driver",
        version: "0.1.0",
        checksum: computeFileSha256(script),
        host: "stdio",
        entry: process.platform === "win32" ? "python" : "python3",
        args: [script],
        env: { PYTHONPATH: helper },
      },
      { baseDir: repoRoot },
    );
    const provider = kernel.getDriver("python-fixture-driver");
    if (!provider) throw new Error("python-fixture-driver not registered");
    const target = (await provider.listTargets())[0];
    if (!target) throw new Error("the Python driver returned no targets");
    return {
      provider,
      target,
      unhandledTarget: MOCK_UNHANDLED_TARGET,
      fillCase: { findRef: (root) => refOf(root, "textbox", "Note"), value: "hello from the exit test" },
      staleRefCase: {
        findTargetRef: (root) => refOf(root, "button", "Save"),
        async invalidate(drv, targetId, root) {
          const save = refOf(root, "button", "Save");
          if (!save) throw new Error("Save button not found");
          await drv.perform(targetId, save, { kind: "click" });
        },
      },
      trackedPids: () => [(loaded.host as StdioPluginHost).pid],
      cleanup: () => kernel.dispose(),
    };
  },
};

describe("Phase 0 exit: one TCK for every plugin", () => {
  it("the reference Python plugin and the in-process mock pass the same TCK checks", async () => {
    const reports: TckReport[] = [await runProviderTck(inProcessMock), await runProviderTck(pythonPlugin)];
    for (const report of reports) expect(report.passed, formatTckReport(report)).toBe(true);
    const [mock, python] = reports.map((r) => r.checks.map((c) => c.id));
    expect(python).toEqual(mock);
    expect(mock?.length).toBeGreaterThanOrEqual(6);
    expect(reports.map((r) => r.host)).toEqual(["in-process", "stdio"]);
  }, 60_000);
});
