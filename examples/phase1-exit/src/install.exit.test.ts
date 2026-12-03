import { describe, expect, it } from "vitest";
import { pending, report } from "./exit.js";
import { checkNpmInstall, checkPipInstall, npmName, npmSmoke } from "./install.js";

// E3: the released packages install cleanly from npm and PyPI and run a flow, on this OS. Run on Linux in CI, on a
// Mac locally and on Windows in the budgeted run, each with the release named in the environment (see install.ts).

const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const npmSpecs = (process.env["TASKWRIGHT_ALPHA_NPM"] ?? "").split(/\s+/).filter(Boolean);
const pypiReqs = (process.env["TASKWRIGHT_ALPHA_PYPI"] ?? "").split(/\s+/).filter(Boolean);

describe("E3 clean installs", () => {
  it(`npm, on ${os}`, (ctx) => {
    if (npmSpecs.length === 0) {
      pending(ctx, "E3", `npm/${os}`, "no release to install yet (PH1-T21, #37; the name is PH1-T26, #97)");
      return;
    }
    const sdk = process.env["TASKWRIGHT_ALPHA_NPM_IMPORT"] ?? npmName(npmSpecs[0] as string);
    const core = process.env["TASKWRIGHT_ALPHA_NPM_CORE"] ?? "@taskwright/core";
    const result = checkNpmInstall(npmSpecs, npmSmoke(sdk, core));
    report({ criterion: "E3", check: `npm/${os}`, status: result.ok ? "pass" : "fail", detail: result.detail });
    expect(result.ok, result.detail).toBe(true);
  });

  it(`PyPI, on ${os}`, (ctx) => {
    const module = process.env["TASKWRIGHT_ALPHA_PY_IMPORT"];
    if (pypiReqs.length === 0 || !module) {
      pending(ctx, "E3", `pypi/${os}`, "no Python release to install yet (PH1-T01, #49 and PH1-T21, #37)");
      return;
    }
    const smoke = `import ${module}\nprint("imported ${module}")\n`;
    const result = checkPipInstall(pypiReqs, smoke);
    report({ criterion: "E3", check: `pypi/${os}`, status: result.ok ? "pass" : "fail", detail: result.detail });
    expect(result.ok, result.detail).toBe(true);
  });

  for (const other of ["linux", "macos", "windows"].filter((o) => o !== os)) {
    it(`npm and PyPI, on ${other}`, (ctx) => {
      pending(ctx, "E3", `installs/${other}`, `run this suite on ${other} with the release named (see install.ts)`);
    });
  }
});
