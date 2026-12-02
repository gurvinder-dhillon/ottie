import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { PluginConfigEntry, ServiceCallEvent } from "@taskwright/protocol";
import {
  ActivityValidationError,
  ServiceConflictError,
  ServiceContractError,
  ServiceNotFoundError,
  StdioPluginHost,
  TaskwrightKernel,
  computeFileSha256,
  isProcessAlive,
} from "./index.js";

// G-D02 / ADR-006: the open service registry, observe-or-wrap events, activities, and a Python provider.

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = resolve(here, "../test-fixtures/registry");
const pythonPath = resolve(here, "../../../python/taskwright-plugin/src");
const coreDistEntry = resolve(here, "../dist/index.js");

const kernels: TaskwrightKernel[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (kernels.length > 0) await kernels.pop()?.dispose();
  while (tempDirs.length > 0) rmSync(tempDirs.pop() as string, { recursive: true, force: true });
});

function newKernel(): TaskwrightKernel {
  const kernel = new TaskwrightKernel();
  kernels.push(kernel);
  return kernel;
}

function inProcessEntry(id: string, file: string): PluginConfigEntry {
  return { id, version: "1.0.0", checksum: computeFileSha256(join(fixtures, file)), host: "in-process", entry: file };
}

function pythonEntry(): PluginConfigEntry {
  return {
    id: "python-documents",
    version: "1.0.0",
    checksum: computeFileSha256(join(fixtures, "documents_python.py")),
    host: "stdio",
    entry: "python3",
    args: ["documents_python.py"],
    env: { PYTHONPATH: pythonPath },
  };
}

async function loadCommunityAndPack(kernel: TaskwrightKernel): Promise<void> {
  await kernel.loadPluginFromConfig(inProcessEntry("community-documents", "documents-community.mjs"), {
    baseDir: fixtures,
  });
  await kernel.loadPluginFromConfig(inProcessEntry("invoice-pack", "invoice-pack.mjs"), { baseDir: fixtures });
}

describe("service registry (ADR-006, G-D02)", () => {
  it("a community plugin defines a new service and a pack consumes it, without core changes", async () => {
    const kernel = newKernel();
    await loadCommunityAndPack(kernel);

    expect(kernel.services.list()).toEqual([
      { name: "documents", contractVersion: "1.0.0", pluginId: "community-documents", shadowed: [] },
    ]);
    expect(kernel.activities.list().map((a) => a.id)).toEqual(["invoice.read"]);
    await expect(kernel.activities.run("invoice.read", { path: "inv-1.pdf" })).resolves.toEqual({
      vendor: "ACME",
      amount: 120.5,
      parser: "community-ts",
    });
  });

  it("explains a missing service, and validates activity input and output", async () => {
    const kernel = newKernel();
    await kernel.loadPluginFromConfig(inProcessEntry("invoice-pack", "invoice-pack.mjs"), { baseDir: fixtures });

    const missing = kernel.activities.run("invoice.read", { path: "inv-1.pdf" });
    await expect(missing).rejects.toBeInstanceOf(ServiceNotFoundError);
    await expect(missing).rejects.toThrow(/No plugin provides the service "documents"/);
    await expect(kernel.activities.run("invoice.read", { path: "" })).rejects.toBeInstanceOf(ActivityValidationError);
    await expect(kernel.activities.run("no.such", {})).rejects.toThrow(/Loaded activities: invoice.read/);

    await kernel.registerPlugin(
      definePlugin({
        id: "bad-documents",
        provides: { services: [defineService("documents", "1.0.0", { parse: () => ({ text: "nothing here" }) })] },
      }),
    );
    await expect(kernel.activities.run("invoice.read", { path: "x.pdf" })).rejects.toThrow(/no invoice found/);
  });

  it("requires an explicit replaces to take over a service, and restores the original on unload", async () => {
    const kernel = newKernel();
    await loadCommunityAndPack(kernel);
    const rival = (replaces?: string[]) =>
      definePlugin({
        id: "rival-documents",
        version: "2.0.0",
        ...(replaces ? { replaces } : {}),
        provides: {
          services: [
            defineService("documents", "1.1.0", { parse: async () => ({ text: "INVOICE RIVAL 9", parser: "rival" }) }),
          ],
        },
      });

    await expect(kernel.registerPlugin(rival())).rejects.toBeInstanceOf(ServiceConflictError);
    expect(kernel.plugins.has("rival-documents")).toBe(false);

    await kernel.registerPlugin(rival(["documents"]));
    expect(kernel.services.list()[0]).toMatchObject({ pluginId: "rival-documents", shadowed: ["community-documents"] });
    await expect(kernel.activities.run("invoice.read", { path: "a.pdf" })).resolves.toMatchObject({ parser: "rival" });

    await kernel.unloadPlugin("rival-documents");
    await expect(kernel.activities.run("invoice.read", { path: "a.pdf" })).resolves.toMatchObject({
      parser: "community-ts",
    });
  });

  it("checks contract versions on lookup", async () => {
    const kernel = newKernel();
    await loadCommunityAndPack(kernel);
    expect(() => kernel.services.get("documents", { contract: "^2.0.0" })).toThrow(ServiceContractError);
    expect(() => kernel.services.get("documents", { contract: "^1.0.0" })).not.toThrow();
  });

  it("lets plugins observe and wrap any service call, and removes their handlers on unload", async () => {
    const kernel = newKernel();
    await loadCommunityAndPack(kernel);
    const seen: string[] = [];

    await kernel.registerPlugin(
      definePlugin({
        id: "audit",
        provides: {},
        setup(ctx) {
          ctx.on<ServiceCallEvent>("documents.parse", (call) => {
            seen.push(`audit:${String(call.args[0])}`);
          });
        },
      }),
    );
    await kernel.registerPlugin(
      definePlugin({
        id: "guard",
        provides: {},
        setup(ctx) {
          ctx.wrap<ServiceCallEvent>("documents.parse", async (call, next) => {
            if (String(call.args[0]).includes("secret")) throw new Error("blocked by guard");
            seen.push("guard");
            return next({ ...call, args: [`scanned/${String(call.args[0])}`] });
          });
        },
      }),
    );
    await kernel.registerPlugin(
      definePlugin({
        id: "cache",
        provides: {},
        setup(ctx) {
          ctx.wrap<ServiceCallEvent>("documents.parse", async (call, next) => {
            seen.push(`cache:${String(call.args[0])}`);
            if (call.args[0] === "scanned/cached.pdf") return { text: "INVOICE CACHED 1", parser: "cache" };
            return next();
          });
        },
      }),
    );

    // Observers first, then wrappers outermost-first; the guard's rewritten argument reaches the cache.
    await expect(kernel.activities.run("invoice.read", { path: "inv.pdf" })).resolves.toMatchObject({
      parser: "community-ts",
    });
    expect(seen).toEqual(["audit:inv.pdf", "guard", "cache:scanned/inv.pdf"]);

    // A wrapper can short-circuit or block.
    await expect(kernel.activities.run("invoice.read", { path: "cached.pdf" })).resolves.toMatchObject({
      vendor: "CACHED",
      parser: "cache",
    });
    await expect(kernel.activities.run("invoice.read", { path: "secret.pdf" })).rejects.toThrow("blocked by guard");

    seen.length = 0;
    await kernel.unloadPlugin("guard");
    await kernel.unloadPlugin("cache");
    await kernel.unloadPlugin("audit");
    await kernel.activities.run("invoice.read", { path: "secret.pdf" });
    expect(seen).toEqual([]);
    expect(kernel.events.has("documents.parse")).toBe(false);
  });

  it("a Python plugin provides the existing documents service over stdio, replacing the TypeScript one", async () => {
    const kernel = newKernel();
    await loadCommunityAndPack(kernel);

    const loaded = await kernel.loadPluginFromConfig(pythonEntry(), { baseDir: fixtures });
    const pid = (loaded.host as StdioPluginHost).pid;
    expect(isProcessAlive(pid)).toBe(true);
    expect(kernel.services.list()[0]).toMatchObject({
      pluginId: "python-documents",
      shadowed: ["community-documents"],
    });
    await expect(kernel.activities.run("invoice.read", { path: "inv-2.pdf" })).resolves.toEqual({
      vendor: "ACME",
      amount: 120.5,
      parser: "python",
    });

    await kernel.unloadPlugin("python-documents");
    expect(isProcessAlive(pid)).toBe(false);
    await expect(kernel.activities.run("invoice.read", { path: "inv-2.pdf" })).resolves.toMatchObject({
      parser: "community-ts",
    });
  });

  it.each(["SIGKILL", "SIGTERM"] as const)(
    "leaves no Python plugin process alive when the kernel process gets %s",
    async (signal) => {
      const dir = mkdtempSync(join(tmpdir(), "taskwright-registry-chaos-"));
      tempDirs.push(dir);
      const pidFile = join(dir, "pids.json");
      const worker = join(dir, "worker.mjs");
      writeFileSync(
        worker,
        `
const { TaskwrightKernel } = await import(${JSON.stringify(coreDistEntry)});
const kernel = new TaskwrightKernel();
process.on("SIGTERM", async () => { await kernel.dispose(); process.exit(0); });
const loaded = await kernel.loadPluginFromConfig(${JSON.stringify(pythonEntry())}, { baseDir: ${JSON.stringify(fixtures)} });
await kernel.services.get("documents").parse("warm-up.pdf");
const fs = await import("node:fs");
fs.writeFileSync(${JSON.stringify(`${pidFile}.tmp`)}, JSON.stringify({ python: loaded.host.pid }));
fs.renameSync(${JSON.stringify(`${pidFile}.tmp`)}, ${JSON.stringify(pidFile)});
setInterval(() => {}, 1000);
`,
      );
      const child = spawn(process.execPath, [worker], { stdio: "ignore" });
      const deadline = Date.now() + 15_000;
      while (!existsSync(pidFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      const { python } = JSON.parse(readFileSync(pidFile, "utf8")) as { python: number };
      expect(isProcessAlive(python)).toBe(true);

      child.kill(signal);
      const gone = Date.now() + 5_000;
      while (isProcessAlive(python) && Date.now() < gone) await new Promise((r) => setTimeout(r, 25));
      expect(isProcessAlive(python)).toBe(false);
    },
    20_000,
  );
});
