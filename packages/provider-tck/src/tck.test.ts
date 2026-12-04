import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel, computeFileSha256 } from "@taskwright/core";
import type { StdioPluginHost } from "@taskwright/core";
import { definePlugin } from "@taskwright/protocol";
import type { UiNode } from "@taskwright/protocol";
import { createDriver as createNotesDriver } from "notes-driver";
import {
  MOCK_TARGET,
  MOCK_UNHANDLED_TARGET,
  createBrokenDriver,
  createMockDriver,
  createStdioMockPluginSource,
  formatTckReport,
  runProviderTck,
} from "./index.js";
import type { TckAdapter } from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taskwright-tck-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function findByRoleAndName(root: UiNode, role: UiNode["role"], name: string): string | undefined {
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.role === role && node.name === name) {
      return node.ref;
    }
    if (node.children) {
      for (const child of node.children) stack.push(child);
    }
  }
  return undefined;
}

describe("@taskwright/provider-tck (PH0-T03)", () => {
  it("passes all TCK checks for the mock provider in the in-process host", async () => {
    const adapter: TckAdapter = {
      name: "tck-mock",
      host: "in-process",
      async setup() {
        const kernel = new TaskwrightKernel();
        await kernel.registerPlugin(
          definePlugin({
            id: "tck-mock",
            version: "0.1.0",
            provides: { driver: createMockDriver() },
          }),
        );
        const provider = kernel.getDriver("tck-mock");
        if (!provider) throw new Error("mock driver not registered");

        return {
          provider,
          target: MOCK_TARGET,
          unhandledTarget: MOCK_UNHANDLED_TARGET,
          fillCase: {
            findRef: (root) => findByRoleAndName(root, "textbox", "Message"),
            value: "hello in-process",
          },
          staleRefCase: {
            findTargetRef: (root) => findByRoleAndName(root, "button", "Save"),
            async invalidate(drv, targetId, root) {
              const saveRef = findByRoleAndName(root, "button", "Save");
              if (!saveRef) throw new Error("Save button not found");
              await drv.perform(targetId, saveRef, { kind: "click" });
            },
          },
          async cleanup() {
            await kernel.dispose();
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
    expect(report.passedCount).toBe(8);
    expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual([
      "screenshot-capture",
      "coordinate-actions",
    ]);
    expect(report.failedCount).toBe(0);
  }, 20_000);

  it("passes all TCK checks for the same mock provider in the stdio host (including process-table leak check)", async () => {
    const dir = makeTempDir();
    const scriptPath = join(dir, "tck-mock-stdio.mjs");
    writeFileSync(scriptPath, createStdioMockPluginSource(), "utf8");
    const checksum = computeFileSha256(scriptPath);

    const adapter: TckAdapter = {
      name: "tck-mock-stdio",
      host: "stdio",
      async setup() {
        const kernel = new TaskwrightKernel();
        const loaded = await kernel.loadPluginFromConfig(
          {
            id: "tck-mock-stdio",
            version: "0.1.0",
            checksum,
            host: "stdio",
            entry: process.execPath,
            args: ["tck-mock-stdio.mjs"],
          },
          { baseDir: dir },
        );
        const provider = kernel.getDriver("tck-mock-stdio");
        if (!provider) throw new Error("stdio mock driver not registered");
        const childPid = (loaded.host as StdioPluginHost).pid;

        return {
          provider,
          target: MOCK_TARGET,
          unhandledTarget: MOCK_UNHANDLED_TARGET,
          fillCase: {
            findRef: (root) => findByRoleAndName(root, "textbox", "Message"),
            value: "hello stdio",
          },
          staleRefCase: {
            findTargetRef: (root) => findByRoleAndName(root, "button", "Save"),
            async invalidate(drv, targetId, root) {
              const saveRef = findByRoleAndName(root, "button", "Save");
              if (!saveRef) throw new Error("Save button not found");
              await drv.perform(targetId, saveRef, { kind: "click" });
            },
          },
          trackedPids: () => [childPid],
          async cleanup() {
            await kernel.dispose();
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
    expect(report.passedCount).toBe(8);
    expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual([
      "screenshot-capture",
      "coordinate-actions",
    ]);
    expect(report.failedCount).toBe(0);
  }, 20_000);

  it("passes all TCK checks for community-style example driver (examples/notes-driver)", async () => {
    const adapter: TckAdapter = {
      name: "examples/notes-driver",
      host: "in-process",
      async setup() {
        const provider = createNotesDriver();
        const targets = await provider.listTargets();
        const target = targets[0];
        if (!target) throw new Error("notes-driver returned no targets");

        return {
          provider,
          target,
          unhandledTarget: MOCK_UNHANDLED_TARGET,
          fillCase: {
            findRef: (root) => findByRoleAndName(root, "textbox", "Note"),
            value: "meeting notes",
          },
          staleRefCase: {
            findTargetRef: (root) => findByRoleAndName(root, "button", "Save"),
            async invalidate(drv, targetId, root) {
              const saveRef = findByRoleAndName(root, "button", "Save");
              if (!saveRef) throw new Error("Save button not found");
              await drv.perform(targetId, saveRef, { kind: "click" });
            },
          },
          async cleanup() {
            await provider.dispose?.();
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
    expect(report.passedCount).toBe(8);
    expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual([
      "screenshot-capture",
      "coordinate-actions",
    ]);
  });

  it("passes all TCK checks for the reference Python stdio driver plugin (examples/python-plugin, PH0-T17)", async () => {
    const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    const pluginScript = join(repoRoot, "examples", "python-plugin", "plugin.py");
    const pythonHelperSrc = join(repoRoot, "python", "taskwright-plugin", "src");
    const checksum = computeFileSha256(pluginScript);
    const pythonCmd = process.platform === "win32" ? "python" : "python3";

    const adapter: TckAdapter = {
      name: "examples/python-plugin",
      host: "stdio",
      async setup() {
        const kernel = new TaskwrightKernel();
        const loaded = await kernel.loadPluginFromConfig(
          {
            id: "python-fixture-driver",
            version: "0.1.0",
            checksum,
            host: "stdio",
            entry: pythonCmd,
            args: [pluginScript],
            env: {
              PYTHONPATH: process.env["PYTHONPATH"]
                ? `${pythonHelperSrc}:${process.env["PYTHONPATH"]}`
                : pythonHelperSrc,
            },
          },
          { baseDir: repoRoot },
        );
        const provider = kernel.getDriver("python-fixture-driver");
        if (!provider) throw new Error("python-fixture-driver not registered");
        const childPid = (loaded.host as StdioPluginHost).pid;
        const targets = await provider.listTargets();
        const target = targets[0];
        if (!target) throw new Error("python-fixture-driver returned no targets");

        return {
          provider,
          target,
          unhandledTarget: MOCK_UNHANDLED_TARGET,
          fillCase: {
            findRef: (root) => findByRoleAndName(root, "textbox", "Note"),
            value: "hello from python stdio",
          },
          staleRefCase: {
            findTargetRef: (root) => findByRoleAndName(root, "button", "Save"),
            async invalidate(drv, targetId, root) {
              const saveRef = findByRoleAndName(root, "button", "Save");
              if (!saveRef) throw new Error("Save button not found");
              await drv.perform(targetId, saveRef, { kind: "click" });
            },
          },
          trackedPids: () => [childPid],
          async cleanup() {
            await kernel.dispose();
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
    expect(report.passedCount).toBe(8);
    expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual([
      "screenshot-capture",
      "coordinate-actions",
    ]);
    expect(report.failedCount).toBe(0);
  }, 20_000);

  it("catches a deliberately broken provider and produces a readable failure report", async () => {
    const adapter: TckAdapter = {
      name: "tck-broken",
      host: "in-process",
      async setup() {
        return {
          provider: createBrokenDriver(),
          target: MOCK_TARGET,
          unhandledTarget: MOCK_UNHANDLED_TARGET,
          async cleanup() {
            // no-op
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    const formatted = formatTckReport(report);

    expect(report.passed).toBe(false);
    expect(report.failedCount).toBeGreaterThanOrEqual(4);

    const failedIds = report.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failedIds).toContain("descriptor-and-routing");
    expect(failedIds).toContain("node-normalisation");
    expect(failedIds).toContain("action-and-unknown-target");
    expect(failedIds).toContain("stale-ref-handling");

    expect(formatted).toContain("Provider TCK [FAIL] tck-broken");
    expect(formatted).toContain("✗ node-normalisation");
    expect(formatted).toContain("Reason:");
  });
});
