import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkNpmInstall, checkPipInstall, npmName } from "./install.js";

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
    expect(npmName("taskwright-rpa@1.0.0")).toBe("taskwright-rpa");
    expect(npmName("@scope/sdk")).toBe("@scope/sdk");
  });

  it("installs a package into an empty folder and runs a smoke script against it", () => {
    const tarball = packFake();
    const ok = checkNpmInstall([tarball], `import { hello } from "fake-sdk";\nconsole.log(hello("alpha"));\n`, ["--offline"]);
    expect(ok).toEqual({ ok: true, detail: "hello alpha" });
    const broken = checkNpmInstall([tarball], `import { missing } from "fake-sdk";\nmissing();\n`, ["--offline"]);
    expect(broken.ok).toBe(false);
  }, 120_000);

  it("creates a fresh virtual environment and runs a smoke script with its Python", () => {
    const result = checkPipInstall([], `import sys\nprint("venv" if sys.prefix != sys.base_prefix else "system")\n`);
    expect(result).toEqual({ ok: true, detail: "venv" });
  }, 120_000);
});
