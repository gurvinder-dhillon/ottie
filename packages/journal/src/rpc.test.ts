import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Journal, createJournalRpcHandler, serveJournalRpc } from "./index.js";

// ADR-004 §2.6: step bodies run in Python; the kernel's journal journals their results over JSON-RPC.

const client = resolve(dirname(fileURLToPath(import.meta.url)), "../test-fixtures/journal_client.py");
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function workdir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-journal-rpc-"));
  dirs.push(dir);
  return dir;
}

/** Runs the Python client against a journal served on its stdio; resolves with its exit code or signal. */
async function runPython(journal: Journal, dir: string, env: Record<string, string> = {}) {
  const child = spawn("python3", ["-I", client, "run-py", join(dir, "effects.log")], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const served = serveJournalRpc(journal, child.stdout, child.stdin);
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
    child.on("exit", (code, signal) => done({ code, signal })),
  );
  child.stdin.end();
  await served;
  return exit;
}

const effects = (dir: string) => {
  const file = join(dir, "effects.log");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};

describe("journal RPC", () => {
  it("journals the results of steps run in Python, and replays them without running Python bodies again", async () => {
    const dir = workdir();
    const journal = new Journal(join(dir, "journal.db"));
    try {
      expect(await runPython(journal, dir)).toEqual({ code: 0, signal: null });
      expect(journal.getRun("run-py")).toMatchObject({ status: "completed" });
      expect(journal.steps("run-py").map((s) => [s.name, s.status])).toEqual([
        ["read-config", "done"],
        ["charge-card", "done"],
      ]);
      expect(await runPython(journal, dir)).toEqual({ code: 0, signal: null });
      expect(effects(dir)).toEqual(["read-config", "charge-card"]);
    } finally {
      journal.close();
    }
  });

  it("pauses when the Python process dies after an unprotected step's effect, and never repeats it", async () => {
    const dir = workdir();
    const journal = new Journal(join(dir, "journal.db"));
    try {
      expect(await runPython(journal, dir, { KILL_AT: "charge-card:after-body" })).toEqual({
        code: null,
        signal: "SIGKILL",
      });
      expect(await runPython(journal, dir)).toEqual({ code: 3, signal: null });
      expect(journal.getRun("run-py")).toMatchObject({ status: "paused", pausedStep: "charge-card" });
      expect(await runPython(journal, dir)).toEqual({ code: 3, signal: null });
      // read-config ran once (completed before the crash); the charge ran exactly once.
      expect(effects(dir)).toEqual(["read-config", "charge-card"]);
    } finally {
      journal.close();
    }
  });

  it("returns JSON-RPC errors for bad requests instead of throwing", () => {
    const dir = workdir();
    const journal = new Journal(join(dir, "journal.db"));
    try {
      const handle = createJournalRpcHandler(journal);
      expect(handle({ jsonrpc: "2.0", id: 1, method: "journal/nope", params: {} })).toMatchObject({
        id: 1,
        error: { code: -32601 },
      });
      expect(handle({ jsonrpc: "2.0", id: 2, method: "journal/stepBegin", params: { runId: "r" } })).toMatchObject({
        error: { code: -32602 },
      });
      expect(
        handle({ jsonrpc: "2.0", id: 3, method: "journal/stepBegin", params: { runId: "r", seq: 0, name: "x" } }),
      ).toMatchObject({
        error: { code: -32603, message: 'run "r" was never begun' },
      });
      expect(handle({ id: 4 })).toMatchObject({ error: { code: -32600 } });
      expect(handle({ jsonrpc: "2.0", id: 5, method: "journal/runBegin", params: { runId: "r" } })).toMatchObject({
        result: { status: "running", resumed: false },
      });
      expect(
        handle({ jsonrpc: "2.0", id: 6, method: "journal/stepProbed", params: { runId: "r", name: "x", done: true } }),
      ).toMatchObject({ error: { code: -32602 } });
    } finally {
      journal.close();
    }
  });
});
