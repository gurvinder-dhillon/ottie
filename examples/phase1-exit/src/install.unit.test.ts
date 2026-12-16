import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkNpmInstall,
  checkPipInstall,
  installEvidence,
  npmCommand,
  npmName,
  npmSmoke,
  npmVersion,
} from "./install.js";

// The E3 checker works today, offline: a tiny package is packed into a tarball and installed into an empty folder
// exactly as a registry package would be (same npm install path), then a smoke script imports it.

const root = mkdtempSync(join(tmpdir(), "tw-ph1-install-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function packFake(): string {
  const pkg = join(root, "fake-sdk");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "fake-sdk", version: "0.1.0", type: "module", main: "index.js" }));
  writeFileSync(join(pkg, "index.js"), "export const hello = (n) => 'hello ' + n;\n");
  const file = execFileSync("npm", ["pack", "--silent", "--pack-destination", root], { cwd: pkg, encoding: "utf8" }).trim();
  return join(root, file);
}

describe("clean-install checker (PH1-T22 E3)", () => {
  it("names packages from specs", () => {
    expect(npmName("@scope/sdk@0.1.0-alpha.1")).toBe("@scope/sdk");
    expect(npmName("ottie-rpa@1.0.0")).toBe("ottie-rpa");
    expect(npmName("@scope/sdk")).toBe("@scope/sdk");
  });

  it("runs npm through its CLI script on Windows, and as `npm` elsewhere", () => {
    expect(npmCommand("linux")).toEqual(["npm", []]);
    expect(npmCommand("darwin")).toEqual(["npm", []]);
    // A Windows Node install keeps npm next to node.exe; fall back to `npm` when it is not there.
    const nodeDir = join(root, "node-win");
    mkdirSync(join(nodeDir, "node_modules", "npm", "bin"), { recursive: true });
    writeFileSync(join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"), "");
    const node = join(nodeDir, "node.exe");
    expect(npmCommand("win32", node)).toEqual([node, [join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js")]]);
    expect(npmCommand("win32", join(root, "elsewhere", "node.exe"))).toEqual(["npm", []]);
  });

  it("installs a package into an empty folder and runs a smoke script against it", () => {
    const tarball = packFake();
    const ok = checkNpmInstall([tarball], `import { hello } from "fake-sdk";\nconsole.log(hello("alpha"));\n`, ["--offline"]);
    expect(ok).toEqual({ ok: true, detail: "hello alpha" });
    const broken = checkNpmInstall([tarball], `import { missing } from "fake-sdk";\nmissing();\n`, ["--offline"]);
    expect(broken.ok).toBe(false);
  }, 120_000);

  it("writes an npm smoke script that Node 22 can parse (no explicit resource management)", () => {
    const file = join(root, "smoke.mjs");
    writeFileSync(file, npmSmoke("@ottie-ai/sdk"));
    // Newer Node parses `await using`; switch that off so this fails here as it did on Node 22 in the release.
    const v8 = execFileSync(process.execPath, ["--v8-options"], { encoding: "utf8" });
    const flags = v8.includes("js-explicit-resource-management") ? ["--no-js-explicit-resource-management"] : [];
    expect(() => execFileSync(process.execPath, [...flags, "--check", file], { stdio: "pipe" })).not.toThrow();
  });

  it("reads another OS's committed install results, for the release under test only", () => {
    expect(npmVersion("@ottie-ai/sdk@0.1.0-alpha.1")).toBe("0.1.0-alpha.1");
    expect(npmVersion("@ottie-ai/sdk")).toBeUndefined();
    const file = join(root, "installs.json");
    expect(installEvidence(file, "linux", "0.1.0-alpha.1")).toBeUndefined();
    const run = "https://github.com/o/r/actions/runs/1";
    writeFileSync(
      file,
      JSON.stringify({
        version: "0.1.0-alpha.1",
        results: [
          { os: "linux", registry: "npm", status: "passed", run },
          { os: "linux", registry: "pypi", status: "passed", run },
          { os: "windows", registry: "npm", status: "failed", run },
        ],
      }),
    );
    expect(installEvidence(file, "linux", "0.1.0-alpha.1")).toEqual({ npm: "passed", pypi: "passed", runs: [run] });
    expect(installEvidence(file, "linux", "0.1.0-alpha.2")).toBeUndefined(); // another release
    expect(installEvidence(file, "windows", "0.1.0-alpha.1")).toBeUndefined(); // PyPI missing
    expect(installEvidence(file, "linux", undefined)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ version: "0.1.0-alpha.1", results: [{ os: "linux", registry: "npm", status: "ok", run }] }));
    expect(() => installEvidence(file, "linux", "0.1.0-alpha.1")).toThrow();
  });

  it("creates a fresh virtual environment and runs a smoke script with its Python", () => {
    const result = checkPipInstall([], `import sys\nprint("venv" if sys.prefix != sys.base_prefix else "system")\n`);
    expect(result).toEqual({ ok: true, detail: "venv" });
  }, 120_000);
});
