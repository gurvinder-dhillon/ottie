// SPDX-License-Identifier: Apache-2.0
// E3 (PH1-T22): "packages install cleanly from npm and PyPI on all three OSes". Installs the release under test into
// an empty folder (npm) or a fresh virtual environment (pip), with nothing from this repository on the path, and runs
// a smoke flow through the installed SDK: a durable step on the journal, no browser needed.
//
// The release is named by environment variables, because its package names are still being chosen (PH1-T26):
//   TASKWRIGHT_ALPHA_NPM         install specs, space separated, e.g. "@scope/sdk@0.1.0-alpha.1"
//   TASKWRIGHT_ALPHA_NPM_IMPORT  the SDK's import name (default: the first spec without its version)
//   TASKWRIGHT_ALPHA_NPM_CORE    the kernel's import name (default "@taskwright/core"; the SDK does not re-export
//                                the kernel yet, which the alpha quickstart should fix)
//   TASKWRIGHT_ALPHA_PYPI        pip requirements, space separated, e.g. "taskwright-rpa==0.1.0a1"
//   TASKWRIGHT_ALPHA_PY_IMPORT   the Python SDK's module name

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface InstallResult {
  readonly ok: boolean;
  /** What failed, or what the smoke flow printed. */
  readonly detail: string;
}

function run(file: string, args: readonly string[], cwd: string): string {
  return execFileSync(file, args, { cwd, encoding: "utf8", stdio: "pipe", timeout: 600_000, env: cleanEnv() });
}

/** The environment without this repository's Node and Python paths, so nothing resolves from the checkout. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["NODE_PATH"];
  delete env["PYTHONPATH"];
  delete env["VIRTUAL_ENV"];
  return env;
}

/** The package name in an npm spec: "@scope/sdk@0.1.0" -> "@scope/sdk", "./x.tgz" stays as is. */
export function npmName(spec: string): string {
  if (spec.startsWith(".") || spec.startsWith("/") || spec.endsWith(".tgz")) return spec;
  const at = spec.lastIndexOf("@");
  return at > 0 ? spec.slice(0, at) : spec;
}

/**
 * Installs `specs` with npm into an empty folder and runs `smoke` there (an ES module importing `importName`).
 * `extraArgs` lets tests install offline from local tarballs.
 */
export function checkNpmInstall(
  specs: readonly string[],
  smoke: string,
  extraArgs: readonly string[] = [],
): InstallResult {
  const dir = mkdtempSync(join(tmpdir(), "tw-ph1-npm-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "clean-install", private: true, type: "module" }));
    run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error", ...extraArgs, ...specs], dir);
    writeFileSync(join(dir, "smoke.mjs"), smoke);
    return { ok: true, detail: run(process.execPath, ["smoke.mjs"], dir).trim() };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string };
    return { ok: false, detail: `${e.stderr ?? ""}${e.stdout ?? ""}`.slice(-800) || e.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The npm smoke flow: one durable step on a journal in the install folder. */
export function npmSmoke(importName: string, coreImport = "@taskwright/core"): string {
  return `import { createRuntime, journalExecutorPlugin, workflow, z } from ${JSON.stringify(importName)};
import { TaskwrightKernel } from ${JSON.stringify(coreImport)};
const flow = workflow({ id: "smoke", input: z.object({ name: z.string() }), run: (ctx, i) => ctx.step("greet", () => "hello " + i.name) });
const kernel = new TaskwrightKernel();
await kernel.registerPlugin(journalExecutorPlugin({ path: "journal.db" }));
const outcome = await createRuntime({ kernel }).run(flow, { name: "alpha" }, { runId: "smoke-1" });
await kernel.dispose();
if (outcome.status !== "completed" || outcome.result !== "hello alpha") { console.error(JSON.stringify(outcome)); process.exit(1); }
console.log("smoke flow completed: " + outcome.result);
`;
}

/** Installs `requirements` into a new virtual environment and runs `smoke` with its Python. */
export function checkPipInstall(requirements: readonly string[], smoke: string, python = "python3"): InstallResult {
  const dir = mkdtempSync(join(tmpdir(), "tw-ph1-pip-"));
  try {
    run(python, ["-m", "venv", "venv"], dir);
    const venvPython = join(dir, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    if (requirements.length > 0) {
      run(venvPython, ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", ...requirements], dir);
    }
    writeFileSync(join(dir, "smoke.py"), smoke);
    return { ok: true, detail: run(venvPython, ["smoke.py"], dir).trim() };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string };
    return { ok: false, detail: `${e.stderr ?? ""}${e.stdout ?? ""}`.slice(-800) || e.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
