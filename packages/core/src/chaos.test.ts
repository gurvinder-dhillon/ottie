import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@taskwright/protocol";
import { computeFileSha256, isProcessAlive, listProcessTreePids } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const coreDistEntry = resolve(here, "../dist/index.js");

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taskwright-chaos-"));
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

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function waitForFile(filePath: string, timeoutMs: number): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, "utf8").trim();
      if (content.endsWith("}")) {
        return content;
      }
    }
    await delay(15);
  }
  return undefined;
}

async function waitForPidsToExit(pids: number[], timeoutMs: number): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const survivors = pids.filter((pid) => isProcessAlive(pid));
    if (survivors.length === 0) {
      return [];
    }
    await delay(25);
  }
  return pids.filter((pid) => isProcessAlive(pid));
}

describe("PH0-T04 chaos test: killing runs leaves zero orphaned child processes", () => {
  it("leaves no child or grandchild process alive in the OS process table across random SIGTERM and SIGKILL kills", async () => {
    const dir = makeTempDir();
    const pluginPath = join(dir, "chaos-stdio-plugin.mjs");
    const workerPath = join(dir, "chaos-worker.mjs");

    // A stdio plugin that spawns a persistent grandchild (simulating a browser/driver sidecar)
    // and cleans it up on SIGTERM, SIGINT, or stdin EOF (parent SIGKILL).
    writeFileSync(
      pluginPath,
      `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const pidsFile = process.env.CHAOS_PIDS_FILE;

const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000);"], {
  stdio: "ignore",
});

function cleanupAndExit() {
  try {
    if (grandchild.pid) process.kill(grandchild.pid, "SIGKILL");
  } catch {}
  process.exit(0);
}

process.on("SIGTERM", cleanupAndExit);
process.on("SIGINT", cleanupAndExit);
process.stdin.on("end", cleanupAndExit);
process.stdin.on("close", cleanupAndExit);

if (pidsFile) {
  writeFileSync(
    pidsFile,
    JSON.stringify({ pluginPid: process.pid, grandchildPid: grandchild.pid }),
    "utf8",
  );
}

const manifest = {
  id: "chaos-plugin",
  version: "0.1.0",
  protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
  host: "stdio",
  provides: {
    driver: {
      id: "chaos-plugin",
      capabilities: {
        backgroundActions: true,
        skeletonDrill: false,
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
  if (req.method === "plugin/handshake") {
    result = { manifest };
  } else if (req.method === "plugin/shutdown") {
    result = { ok: true };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
    cleanupAndExit();
    return;
  } else if (req.method === "driver/canHandle") {
    result = { score: 90 };
  } else if (req.method === "driver/snapshot") {
    result = {
      snapshotId: "chaos-snap",
      root: {
        ref: "@c:0",
        role: "window",
        states: { enabled: true, visible: true, focused: true },
        hasChildren: false,
      },
    };
  } else {
    result = { ok: true };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
});
`,
      "utf8",
    );

    const checksum = computeFileSha256(pluginPath);

    writeFileSync(
      workerPath,
      `
import { pathToFileURL } from "node:url";
const { TaskwrightKernel } = await import(${JSON.stringify(coreDistEntry)});

const kernel = new TaskwrightKernel();

const handleSignal = async () => {
  await kernel.dispose();
  process.exit(0);
};
process.on("SIGTERM", handleSignal);
process.on("SIGINT", handleSignal);

await kernel.loadPluginFromConfig(
  {
    id: "chaos-plugin",
    version: "0.1.0",
    checksum: ${JSON.stringify(checksum)},
    host: "stdio",
    entry: process.execPath,
    args: ["chaos-stdio-plugin.mjs"],
    env: { CHAOS_PIDS_FILE: process.env.CHAOS_PIDS_FILE ?? "" },
  },
  { baseDir: ${JSON.stringify(dir)} },
);

const match = await kernel.routeTarget({ id: "t1", kind: "desktop" });

// Keep exercising snapshot/perform until killed at a random point.
while (true) {
  await match.provider.snapshot("t1");
  await new Promise((r) => setTimeout(r, 20));
}
`,
      "utf8",
    );

    const signals: Array<NodeJS.Signals> = ["SIGTERM", "SIGKILL", "SIGTERM", "SIGKILL", "SIGTERM", "SIGKILL"];

    for (let i = 0; i < signals.length; i++) {
      const signal = signals[i] ?? "SIGKILL";
      const pidsFile = join(dir, `pids-${i}.json`);

      const worker = spawn(process.execPath, [workerPath], {
        env: { ...process.env, CHAOS_PIDS_FILE: pidsFile },
        stdio: ["ignore", "ignore", "pipe"],
      });

      expect(worker.pid).toBeDefined();
      const workerPid = worker.pid ?? -1;

      // Wait until the stdio plugin and its grandchild are spawned, then wait a randomized jitter.
      const rawPids = await waitForFile(pidsFile, 5_000);
      expect(rawPids).toBeDefined();
      const { pluginPid, grandchildPid } = JSON.parse(rawPids ?? "{}") as {
        pluginPid: number;
        grandchildPid: number;
      };

      const jitterMs = Math.floor(Math.random() * 120) + 10;
      await delay(jitterMs);

      // Kill the run mid-execution.
      process.kill(workerPid, signal);

      await new Promise<void>((resolveExit) => {
        worker.once("exit", () => resolveExit());
        setTimeout(resolveExit, 3_000);
      });

      // Verify from the OS process table that worker, plugin, AND grandchild are all dead.
      const trackedPids = [workerPid, pluginPid, grandchildPid];
      const survivors = await waitForPidsToExit(trackedPids, 3_000);
      expect(survivors).toEqual([]);
      expect(listProcessTreePids(workerPid)).toEqual([]);
      expect(listProcessTreePids(pluginPid)).toEqual([]);
    }
  }, 30_000);

  it("kills a stdio plugin and its grandchild if SIGTERM/dispose lands during handshake (PH1-T32)", async () => {
    const dir = makeTempDir();
    const pluginPath = join(dir, "slow-handshake-plugin.mjs");
    const workerPath = join(dir, "slow-handshake-worker.mjs");
    const pidsFile = join(dir, "pids-handshake.json");

    // Deliberately delays plugin/handshake by 500ms and does NOT self-exit on stdin EOF,
    // pinning the exact window between child spawn and attachHost().
    writeFileSync(
      pluginPath,
      `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000);"], {
  stdio: "ignore",
});

writeFileSync(
  process.env.CHAOS_PIDS_FILE,
  JSON.stringify({ pluginPid: process.pid, grandchildPid: grandchild.pid }),
  "utf8",
);

const manifest = {
  id: "slow-handshake-plugin",
  version: "0.1.0",
  protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
  host: "stdio",
  provides: {},
};

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);
  if (req.method === "plugin/handshake") {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { manifest } }) + "\\n");
    }, 500);
  }
});
`,
      "utf8",
    );

    const checksum = computeFileSha256(pluginPath);

    writeFileSync(
      workerPath,
      `
const { TaskwrightKernel } = await import(${JSON.stringify(coreDistEntry)});
const kernel = new TaskwrightKernel();

process.on("SIGTERM", async () => {
  await kernel.dispose();
  process.exit(0);
});

try {
  await kernel.loadPluginFromConfig(
    {
      id: "slow-handshake-plugin",
      version: "0.1.0",
      checksum: ${JSON.stringify(checksum)},
      host: "stdio",
      entry: process.execPath,
      args: ["slow-handshake-plugin.mjs"],
      env: { CHAOS_PIDS_FILE: process.env.CHAOS_PIDS_FILE ?? "" },
    },
    { baseDir: ${JSON.stringify(dir)} },
  );
} catch {
  // Expected when dispose() aborts the in-flight handshake.
}
`,
      "utf8",
    );

    const worker = spawn(process.execPath, [workerPath], {
      env: { ...process.env, CHAOS_PIDS_FILE: pidsFile },
      stdio: ["ignore", "ignore", "pipe"],
    });
    expect(worker.pid).toBeDefined();
    const workerPid = worker.pid ?? -1;

    const rawPids = await waitForFile(pidsFile, 5_000);
    expect(rawPids).toBeDefined();
    const { pluginPid, grandchildPid } = JSON.parse(rawPids ?? "{}") as {
      pluginPid: number;
      grandchildPid: number;
    };

    // Send SIGTERM while loadPluginFromConfig is mid-handshake (well inside the 500ms delay).
    await delay(50);
    process.kill(workerPid, "SIGTERM");

    await new Promise<void>((resolveExit) => {
      worker.once("exit", () => resolveExit());
      setTimeout(resolveExit, 3_000);
    });

    const survivors = await waitForPidsToExit([workerPid, pluginPid, grandchildPid], 3_000);
    expect(survivors).toEqual([]);
    expect(listProcessTreePids(workerPid)).toEqual([]);
    expect(listProcessTreePids(pluginPid)).toEqual([]);
  }, 15_000);
});
