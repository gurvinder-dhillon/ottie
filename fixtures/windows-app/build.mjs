// SPDX-License-Identifier: Apache-2.0
// Builds the Windows fixture (PH1-T05) with the C# compiler that ships with the .NET Framework on every Windows 10+
// machine: no SDK or download. Output: fixtures/windows-app/dist/OttieFixture.exe.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const WINDOWS_FIXTURE_PROCESS = "OttieFixture";

/** @returns {{ exePath: string, appName: string }} */
export function buildWindowsFixtureApp() {
  if (process.platform !== "win32") throw new Error("the Windows fixture builds only on Windows");
  const windir = process.env["WINDIR"] ?? "C:\\Windows";
  const csc = [
    join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ].find((p) => existsSync(p));
  if (!csc) throw new Error("csc.exe (.NET Framework 4) not found under %WINDIR%\\Microsoft.NET");
  const dist = join(here, "dist");
  mkdirSync(dist, { recursive: true });
  const exePath = join(dist, `${WINDOWS_FIXTURE_PROCESS}.exe`);
  execFileSync(
    csc,
    [
      "/nologo",
      "/target:winexe",
      "/optimize+",
      `/out:${exePath}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      join(here, "InvoiceFixture.cs"),
    ],
    { stdio: "inherit" },
  );
  return { exePath, appName: `${WINDOWS_FIXTURE_PROCESS}.exe` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log(buildWindowsFixtureApp().exePath);
}
