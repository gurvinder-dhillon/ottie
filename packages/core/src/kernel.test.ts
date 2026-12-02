import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, definePlugin } from "@taskwright/protocol";
import type { DriverProvider, TargetDescriptor } from "@taskwright/protocol";
import {
  DisposalStack,
  NoProviderFoundError,
  PluginChecksumError,
  PluginVersionMismatchError,
  TaskwrightKernel,
  computeFileSha256,
  isProcessAlive,
} from "./index.js";
import type { StdioPluginHost } from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taskwright-core-test-"));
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

function createStdioPluginScript(options: { id: string; version: string; score: number }): string {
  return `
import { createInterface } from "node:readline";

const manifest = {
  id: ${JSON.stringify(options.id)},
  version: ${JSON.stringify(options.version)},
  protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
  host: "stdio",
  provides: {
    driver: {
      id: ${JSON.stringify(options.id)},
      capabilities: {
        backgroundActions: true,
        skeletonDrill: true,
        nativeQueryPushdown: false,
        screenshots: false,
      },
    },
  },
};

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);
  let result;
  switch (req.method) {
    case "plugin/handshake":
      result = { manifest };
      break;
    case "plugin/shutdown":
      result = { ok: true };
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
      process.exit(0);
      return;
    case "driver/canHandle":
      result = { score: req.params.target.kind === "desktop" ? ${options.score} : 0 };
      break;
    case "driver/listTargets":
      result = { targets: [{ id: "desk-1", kind: "desktop", appName: "FixtureApp" }] };
      break;
    case "driver/snapshot":
      result = {
        snapshotId: "snap-1",
        root: {
          ref: "@s1:e0",
          role: "window",
          name: "FixtureApp",
          states: { enabled: true, visible: true, focused: true },
          hasChildren: false,
        },
      };
      break;
    case "driver/perform":
      result = { ok: true, value: "performed:" + req.params.action.kind, durationMs: 1 };
      break;
    default:
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: "Method not found: " + req.method },
      }) + "\\n");
      return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
});

process.stdin.on("end", () => process.exit(0));
`;
}

describe("@taskwright/core", () => {
  describe("DisposalStack (LIFO)", () => {
    it("releases resources in strict last-in-first-out order across plugin, run, and step scopes", async () => {
      const order: string[] = [];
      const kernel = new TaskwrightKernel();

      await kernel.registerPlugin(
        definePlugin({
          id: "plugin-a",
          version: "1.0.0",
          provides: {},
          setup(ctx) {
            ctx.defer(() => {
              order.push("plugin-a:1");
            });
            ctx.defer(() => {
              order.push("plugin-a:2");
            });
          },
        }),
      );

      await kernel.registerPlugin(
        definePlugin({
          id: "plugin-b",
          version: "1.0.0",
          provides: {},
          setup(ctx) {
            ctx.defer(() => {
              order.push("plugin-b:1");
            });
          },
        }),
      );

      await expect(
        kernel.withRun("run-1", async (run) => {
          run.defer(() => {
            order.push("run:1");
          });
          run.defer(() => {
            order.push("run:2");
          });

          await run.withStep("step-1", (step) => {
            step.defer(() => {
              order.push("step:1");
            });
            step.defer(() => {
              order.push("step:2");
            });
            throw new Error("step boom");
          });
        }),
      ).rejects.toThrow("step boom");

      await kernel.dispose();

      expect(order).toEqual(["step:2", "step:1", "run:2", "run:1", "plugin-b:1", "plugin-a:2", "plugin-a:1"]);
    });

    it("still runs remaining disposers if one throws", async () => {
      const ran: string[] = [];
      const stack = new DisposalStack();
      stack.defer(() => {
        ran.push("first");
      });
      stack.defer(() => {
        ran.push("failing");
        throw new Error("cleanup error");
      });
      stack.defer(() => {
        ran.push("last");
      });

      await expect(stack.dispose()).rejects.toThrow("cleanup error");
      expect(ran).toEqual(["last", "failing", "first"]);
    });
  });

  describe("In-process plugin host & config pinning", () => {
    it("loads an in-process ESM plugin when checksum and version match, and rejects tampering", async () => {
      const dir = makeTempDir();
      const pluginPath = join(dir, "mock-inproc.mjs");
      writeFileSync(
        pluginPath,
        `
export default {
  id: "mock-inproc",
  version: "1.2.3",
  manifest: {
    id: "mock-inproc",
    version: "1.2.3",
    protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
    host: "in-process",
    provides: {
      driver: {
        id: "mock-inproc",
        capabilities: {
          backgroundActions: true,
          skeletonDrill: false,
          nativeQueryPushdown: false,
          screenshots: false,
        },
      },
    },
  },
  provides: {
    driver: {
      id: "mock-inproc",
      capabilities: {
        backgroundActions: true,
        skeletonDrill: false,
        nativeQueryPushdown: false,
        screenshots: false,
      },
      canHandle(target) {
        return target.kind === "web" ? 100 : 0;
      },
      async listTargets() {
        return [{ id: "web-1", kind: "web", url: "http://localhost:3000" }];
      },
      async snapshot() {
        return {
          snapshotId: "s1",
          root: {
            ref: "@w:0",
            role: "window",
            states: { enabled: true, visible: true, focused: true },
            hasChildren: false,
          },
        };
      },
      async perform() {
        return { ok: true };
      },
    },
  },
};
`,
        "utf8",
      );

      const checksum = computeFileSha256(pluginPath);
      const kernel = new TaskwrightKernel();

      try {
        const loaded = await kernel.loadPluginFromConfig(
          {
            id: "mock-inproc",
            version: "1.2.3",
            checksum,
            host: "in-process",
            entry: "mock-inproc.mjs",
          },
          { baseDir: dir },
        );

        expect(loaded.manifest.id).toBe("mock-inproc");
        const match = await kernel.routeTarget({ id: "t1", kind: "web" });
        expect(match.provider.id).toBe("mock-inproc");
        expect(match.score).toBe(100);
      } finally {
        await kernel.dispose();
      }

      // Tampered checksum must fail before import.
      const kernelBadChecksum = new TaskwrightKernel();
      await expect(
        kernelBadChecksum.loadPluginFromConfig(
          {
            id: "mock-inproc",
            version: "1.2.3",
            checksum: `sha256:${"0".repeat(64)}`,
            host: "in-process",
            entry: "mock-inproc.mjs",
          },
          { baseDir: dir },
        ),
      ).rejects.toBeInstanceOf(PluginChecksumError);

      // Mismatched version pin must fail.
      const kernelBadVersion = new TaskwrightKernel();
      await expect(
        kernelBadVersion.loadPluginFromConfig(
          {
            id: "mock-inproc",
            version: "9.9.9",
            checksum,
            host: "in-process",
            entry: "mock-inproc.mjs",
          },
          { baseDir: dir },
        ),
      ).rejects.toBeInstanceOf(PluginVersionMismatchError);
    });
  });

  describe("Stdio plugin host & TargetRouter", () => {
    it("loads a stdio plugin from config, routes by highest canHandle score, and cleans up the child process", async () => {
      const dir = makeTempDir();
      const scriptPath = join(dir, "desktop-stdio.mjs");
      writeFileSync(
        scriptPath,
        createStdioPluginScript({
          id: "stdio-desktop",
          version: "0.2.0",
          score: 80,
        }),
        "utf8",
      );
      const checksum = computeFileSha256(scriptPath);

      const kernel = new TaskwrightKernel();
      let childPid = -1;

      try {
        const loaded = await kernel.loadPluginFromConfig(
          {
            id: "stdio-desktop",
            version: "0.2.0",
            checksum,
            host: "stdio",
            entry: process.execPath,
            args: ["desktop-stdio.mjs"],
          },
          { baseDir: dir },
        );

        childPid = (loaded.host as StdioPluginHost).pid;
        expect(isProcessAlive(childPid)).toBe(true);

        // Register a specialist in-process driver that scores 100 for SAP desktop windows.
        const sapDriver: DriverProvider = {
          id: "sap-specialist",
          capabilities: {
            backgroundActions: false,
            skeletonDrill: false,
            nativeQueryPushdown: false,
            screenshots: false,
          },
          canHandle: (target: TargetDescriptor) => (target.windowClass === "SAP_FRONTEND_SESSION" ? 100 : 0),
          listTargets: async () => [],
          snapshot: async () => ({
            snapshotId: "sap-1",
            root: {
              ref: "@sap:0",
              role: "window",
              states: { enabled: true, visible: true, focused: true },
              hasChildren: false,
            },
          }),
          perform: async () => ({ ok: true }),
        };

        await kernel.registerPlugin(
          definePlugin({
            id: "sap-specialist",
            version: "0.1.0",
            provides: { driver: sapDriver },
          }),
        );

        // General desktop target routes to stdio-desktop (score 80).
        const desktopMatch = await kernel.routeTarget({
          id: "desk-1",
          kind: "desktop",
          appName: "FixtureApp",
        });
        expect(desktopMatch.provider.id).toBe("stdio-desktop");
        expect(desktopMatch.score).toBe(80);

        const targets = await desktopMatch.provider.listTargets();
        expect(targets).toHaveLength(1);

        const snap = await desktopMatch.provider.snapshot("desk-1");
        expect(snap.root.name).toBe("FixtureApp");

        const res = await desktopMatch.provider.perform("desk-1", "@s1:e0", {
          kind: "click",
        });
        expect(res).toEqual({
          ok: true,
          value: "performed:click",
          durationMs: 1,
        });

        // SAP target routes to sap-specialist (score 100 > 80).
        const sapMatch = await kernel.routeTarget({
          id: "sap-win",
          kind: "desktop",
          windowClass: "SAP_FRONTEND_SESSION",
        });
        expect(sapMatch.provider.id).toBe("sap-specialist");
        expect(sapMatch.score).toBe(100);

        // Unhandled target throws NoProviderFoundError.
        await expect(kernel.routeTarget({ id: "v1", kind: "vision" })).rejects.toBeInstanceOf(NoProviderFoundError);
      } finally {
        await kernel.dispose();
      }

      // Child process must be gone after dispose.
      expect(isProcessAlive(childPid)).toBe(false);
    });
  });
});
