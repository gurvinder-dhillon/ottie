// SPDX-License-Identifier: Apache-2.0
// E3 (PH1-T22): "packages install cleanly from npm and PyPI on all three OSes". Installs the release under test into
// an empty folder (npm) or a fresh virtual environment (pip), with nothing from this repository on the path, and runs
// a smoke flow through the installed SDK: a durable step on the journal, no browser needed.
//
// The release is named by environment variables, because nothing is published yet (PH1-T21):
//   OTTIE_ALPHA_NPM         install specs, space separated, e.g. "@scope/sdk@0.1.0-alpha.1"
//   OTTIE_ALPHA_NPM_IMPORT  the SDK's import name (default: the first spec without its version)
//   OTTIE_ALPHA_PYPI        pip requirements, space separated, e.g. "ottie-rpa==0.1.0a1"
//   OTTIE_ALPHA_PY_IMPORT   the Python SDK's module name

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "@ottie-ai/sdk";

export interface InstallResult {
  readonly ok: boolean;
  /** What failed, or what the smoke flow printed. */
  readonly detail: string;
}

function run(file: string, args: readonly string[], cwd: string): string {
  return execFileSync(file, args, { cwd, encoding: "utf8", stdio: "pipe", timeout: 600_000, env: cleanEnv() });
}

/**
 * How to run npm here. On Windows npm is `npm.cmd`, which Node 22 will not spawn without a shell, so run npm's own
 * CLI script (installed next to node.exe) with this Node instead.
 */
export function npmCommand(platform: NodeJS.Platform = process.platform, node = process.execPath): [string, string[]] {
  if (platform === "win32") {
    const cli = join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
    if (existsSync(cli)) return [node, [cli]];
  }
  return ["npm", []];
}

/** Python on PATH: `python3` on Linux and macOS, `python` on Windows (where `python3` is often a Store alias). */
export const defaultPython = process.platform === "win32" ? "python" : "python3";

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
    const [npm, npmArgs] = npmCommand();
    run(npm, [...npmArgs, "install", "--no-audit", "--no-fund", "--loglevel=error", ...extraArgs, ...specs], dir);
    writeFileSync(join(dir, "smoke.mjs"), smoke);
    return { ok: true, detail: run(process.execPath, ["smoke.mjs"], dir).trim() };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string };
    return { ok: false, detail: `${e.stderr ?? ""}${e.stdout ?? ""}`.slice(-800) || e.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The npm smoke flow: one durable step on a journal in the install folder, with a single SDK import (PH1-T42).
 * Plain JavaScript that Node 22 parses: no `await using`, which Node 22 does not support (the release's 0.1.0-alpha.1
 * install test failed on it), so the runtime is disposed in a `finally`.
 */
export function npmSmoke(importName: string): string {
  return `import { createLocalRuntime, newRunId, workflow, z } from ${JSON.stringify(importName)};
const flow = workflow({ id: "smoke", input: z.object({ name: z.string() }), run: (ctx, i) => ctx.step("greet", () => "hello " + i.name) });
const runtime = await createLocalRuntime({ journal: "journal.db" });
try {
  const outcome = await runtime.run(flow, { name: "alpha" }, { runId: newRunId() });
  if (outcome.status !== "completed" || outcome.result !== "hello alpha") { console.error(JSON.stringify(outcome)); process.exitCode = 1; }
  else console.log("smoke flow completed: " + outcome.result);
} finally {
  await runtime.dispose();
}
`;
}

/** Installs `requirements` into a new virtual environment and runs `smoke` with its Python. */
export function checkPipInstall(requirements: readonly string[], smoke: string, python = defaultPython): InstallResult {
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

export type InstallOs = "linux" | "macos" | "windows";

/**
 * Committed results of the install test on the other OSes (evidence/installs.json), so one strict run on any machine
 * can prove E3 for all three: each entry names the run that produced it (a CI run URL, or "local" for a Mac).
 */
export const InstallEvidenceSchema = z.object({
  /** The npm version the evidence is for, e.g. 0.1.0-alpha.1. */
  version: z.string(),
  results: z.array(
    z.object({
      os: z.enum(["linux", "macos", "windows"]),
      registry: z.enum(["npm", "pypi"]),
      status: z.enum(["passed", "failed"]),
      run: z.union([z.string().url(), z.literal("local")]),
    }),
  ),
});

/** The npm version in an install spec ("@scope/sdk@0.1.0-alpha.1" -> "0.1.0-alpha.1"), or undefined without one. */
export function npmVersion(spec: string): string | undefined {
  const at = spec.lastIndexOf("@");
  return at > 0 ? spec.slice(at + 1) : undefined;
}

/**
 * The committed npm and PyPI results for `os` and `version`: undefined when the file is missing, is for another
 * version, or lacks either registry.
 */
export function installEvidence(
  evidenceFile: string,
  os: InstallOs,
  version: string | undefined,
): { npm: "passed" | "failed"; pypi: "passed" | "failed"; runs: string[] } | undefined {
  if (!existsSync(evidenceFile) || version === undefined) return undefined;
  const evidence = InstallEvidenceSchema.parse(JSON.parse(readFileSync(evidenceFile, "utf8")));
  if (evidence.version !== version) return undefined;
  const npm = evidence.results.find((r) => r.os === os && r.registry === "npm");
  const pypi = evidence.results.find((r) => r.os === os && r.registry === "pypi");
  if (!npm || !pypi) return undefined;
  return { npm: npm.status, pypi: pypi.status, runs: [...new Set([npm.run, pypi.run])] };
}
