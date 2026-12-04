// SPDX-License-Identifier: Apache-2.0
// The Python SDK (PH1-T01) in the exit checks: where it is, and how to run a Python flow on the repository's kernel.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./exit.js";

/** The Python SDK's package folder (PH1-T01). */
export const PYTHON_SDK_DIR = join(REPO_ROOT, "python", "taskwright");

export function pythonSdkAvailable(): boolean {
  return existsSync(join(PYTHON_SDK_DIR, "pyproject.toml"));
}

const execFileAsync = promisify(execFile);

/** The kernel the Python SDK starts in these checks: the repository's CLI. */
export const KERNEL_BIN = join(REPO_ROOT, "packages", "cli", "dist", "bin.js");

export function onPath(command: string): boolean {
  const result = spawnSync(process.platform === "win32" ? "where" : "which", [command], { encoding: "utf8" });
  return result.status === 0;
}

export interface PythonResult {
  readonly variant: string;
  readonly runId: string;
  readonly status: string;
  readonly heals: string[];
  readonly strategy: string | null;
  readonly completed: boolean;
  readonly error: string | null;
}

/**
 * Runs the Python version of the exit invoice flow (python/invoice_flow.py) over `variants`, through the Python SDK on
 * the repository's kernel, in a fresh project made by `taskwright init`. Returns each variant's result.
 */
export async function runPythonFlow(url: string, variants: readonly string[]): Promise<Map<string, PythonResult>> {
  const project = mkdtempSync(join(tmpdir(), "tw-ph1-exit-py-"));
  try {
    execFileSync(process.execPath, [KERNEL_BIN, "init"], { cwd: project, stdio: "pipe" });
    // Asynchronous on purpose: the web fixture runs in this process and must keep answering while Python runs.
    const { stdout: out } = await execFileAsync(
      "uv",
      [
        "run",
        // Installs the workspace's Python packages (the SDK) first, so this works without a prior `uv sync`.
        "--all-packages",
        "python",
        join(REPO_ROOT, "examples", "phase1-exit", "python", "invoice_flow.py"),
        project,
        url,
        ...variants,
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: { ...process.env, TASKWRIGHT_KERNEL: KERNEL_BIN }, timeout: 300_000 },
    );
    const results = out
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as PythonResult);
    return new Map(results.map((r) => [r.variant, r]));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}
