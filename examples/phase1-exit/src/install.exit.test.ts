import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { REPO_ROOT, pending, report } from "./exit.js";
import { checkNpmInstall, checkPipInstall, installEvidence, npmName, npmSmoke, npmVersion } from "./install.js";
import type { InstallOs } from "./install.js";

// E3: the released packages install cleanly from npm and PyPI and run a flow, on this OS. Run on Linux in CI, on a
// Mac locally and on Windows in the budgeted run, each with the release named in the environment (see install.ts).
// The other OSes' results come from evidence/installs.json, committed from those runs, for the same version.

const INSTALL_EVIDENCE = join(REPO_ROOT, "examples", "phase1-exit", "evidence", "installs.json");

const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const npmSpecs = (process.env["OTTIE_ALPHA_NPM"] ?? "").split(/\s+/).filter(Boolean);
const pypiReqs = (process.env["OTTIE_ALPHA_PYPI"] ?? "").split(/\s+/).filter(Boolean);

describe("E3 clean installs", () => {
  it(`npm, on ${os}`, (ctx) => {
    if (npmSpecs.length === 0) {
      pending(ctx, "E3", `npm/${os}`, "no release to install yet (PH1-T21, #37)");
      return;
    }
    const sdk = process.env["OTTIE_ALPHA_NPM_IMPORT"] ?? npmName(npmSpecs[0] as string);
    const result = checkNpmInstall(npmSpecs, npmSmoke(sdk));
    report({ criterion: "E3", check: `npm/${os}`, status: result.ok ? "pass" : "fail", detail: result.detail });
    expect(result.ok, result.detail).toBe(true);
  });

  it(`PyPI, on ${os}`, (ctx) => {
    const module = process.env["OTTIE_ALPHA_PY_IMPORT"];
    if (pypiReqs.length === 0 || !module) {
      pending(ctx, "E3", `pypi/${os}`, "no Python release to install yet (PH1-T21, #37)");
      return;
    }
    const smoke = `import ${module}\nprint("imported ${module}")\n`;
    const result = checkPipInstall(pypiReqs, smoke);
    report({ criterion: "E3", check: `pypi/${os}`, status: result.ok ? "pass" : "fail", detail: result.detail });
    expect(result.ok, result.detail).toBe(true);
  });

  for (const other of (["linux", "macos", "windows"] as const).filter((o): o is InstallOs => o !== os)) {
    it(`npm and PyPI, on ${other}`, (ctx) => {
      const version = npmSpecs[0] === undefined ? undefined : npmVersion(npmSpecs[0]);
      const evidence = installEvidence(INSTALL_EVIDENCE, other, version);
      if (!evidence) {
        const why = `no ${other} result for ${version ?? "this release"} in evidence/installs.json (run the install test there)`;
        pending(ctx, "E3", `installs/${other}`, why);
        return;
      }
      const ok = evidence.npm === "passed" && evidence.pypi === "passed";
      const detail = `npm ${evidence.npm}, PyPI ${evidence.pypi} (${evidence.runs.join(", ")})`;
      report({ criterion: "E3", check: `installs/${other}`, status: ok ? "pass" : "fail", detail });
      expect(ok, detail).toBe(true);
    });
  }
});
