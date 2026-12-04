// SPDX-License-Identifier: Apache-2.0
// `taskwright doctor` (PH1-T43): checks this machine and project, and prints the exact fix for anything missing.
// Node.js 22.13 or later is required (the kernel uses node:sqlite); everything else depends on what you automate, so
// it is reported as a warning with its fix rather than a failure. The install script ends by running it, and people
// following the manual install run it themselves.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolvePluginPackage } from "../plugins.js";

export type DoctorStatus = "ok" | "warn" | "fail" | "skip";

export interface DoctorCheck {
  readonly id: string;
  readonly title: string;
  readonly status: DoctorStatus;
  readonly detail: string;
  /** The exact command or setting that fixes it. */
  readonly fix?: string;
}

/** What the checks look at: the real machine by default, replaceable in tests. */
export interface DoctorProbes {
  readonly nodeVersion: string;
  readonly platform: NodeJS.Platform;
  readonly cliVersion: string;
  hasProjectConfig(): boolean;
  /** Loads the project's plugins and returns the driver ids, or throws why it cannot. */
  loadProjectDrivers(): Promise<string[]>;
  resolvePackage(name: string): string | undefined;
  /** Whether Playwright's headless Chromium starts: a description if it does, `undefined` if not. */
  chromium(): Promise<string | undefined>;
  desktopPermissions(): Promise<{ accessibility: string; screenRecording: string } | undefined>;
  /** The Python SDK's version if `import taskwright` works, `undefined` if Python or the SDK is missing. */
  pythonSdk(): string | undefined;
  /** Node.js releases (nodejs.org/dist/index.json), `undefined` when offline or not asked (`--offline`). */
  nodeReleases(): Promise<readonly NodeRelease[] | undefined>;
}

/** One entry of nodejs.org/dist/index.json: `security` is true for releases that fix vulnerabilities. */
export interface NodeRelease {
  readonly version: string;
  readonly security: boolean;
}

function parseVersion(version: string): [number, number, number] {
  const [a = 0, b = 0, c = 0] = version.replace(/^v/, "").split(".").map(Number);
  return [a, b, c];
}

function newer(a: string, b: string): boolean {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if ((x[i] as number) !== (y[i] as number)) return (x[i] as number) > (y[i] as number);
  return false;
}

/**
 * Whether a newer release of the same Node.js major line fixes security issues (PH1-T23): the runtime is the user's,
 * so doctor tells them when to update it. Returns the newest release of the line when one of the newer ones is a
 * security release.
 */
export function pendingNodeSecurity(current: string, releases: readonly NodeRelease[]): string | undefined {
  const major = parseVersion(current)[0];
  const ahead = releases.filter((r) => parseVersion(r.version)[0] === major && newer(r.version, current));
  if (!ahead.some((r) => r.security)) return undefined;
  return ahead.reduce((best, r) => (newer(r.version, best.version) ? r : best)).version;
}

export const MIN_NODE = [22, 13] as const;

export function nodeSatisfies(version: string, min: readonly [number, number] = MIN_NODE): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > min[0] || (major === min[0] && minor >= min[1]);
}

const WEB = "@taskwright/provider-playwright";
const DESKTOP = "@taskwright/provider-agent-desktop";

/** Runs every check. A `fail` means something required is missing (doctor exits non-zero). */
export async function runDoctor(p: DoctorProbes): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const nodeOk = nodeSatisfies(p.nodeVersion);
  checks.push({
    id: "node",
    title: "Node.js",
    status: nodeOk ? "ok" : "fail",
    detail: `${p.nodeVersion} (${MIN_NODE.join(".")} or later is needed)`,
    ...(nodeOk
      ? {}
      : { fix: `Install Node.js ${MIN_NODE.join(".")} or later: https://nodejs.org (or your package manager)` }),
  });
  const releases = nodeOk ? await p.nodeReleases() : undefined;
  if (nodeOk) {
    const update = releases ? pendingNodeSecurity(p.nodeVersion, releases) : undefined;
    checks.push({
      id: "node-security",
      title: "Node.js security releases",
      status: !releases ? "skip" : update ? "warn" : "ok",
      detail: !releases
        ? "not checked (offline, or --offline)"
        : update
          ? `a newer ${p.nodeVersion.split(".")[0]}.x release fixes security issues: ${update}`
          : `no security release newer than ${p.nodeVersion} in its line`,
      ...(update ? { fix: `Update Node.js to ${update} or later: https://nodejs.org (or your package manager)` } : {}),
    });
  }
  checks.push({ id: "cli", title: "Taskwright CLI", status: "ok", detail: p.cliVersion });

  if (p.hasProjectConfig()) {
    try {
      const drivers = await p.loadProjectDrivers();
      checks.push({
        id: "project",
        title: "Project",
        status: "ok",
        detail: `taskwright.config.json loads; drivers: ${drivers.length > 0 ? drivers.join(", ") : "none"}`,
      });
    } catch (error) {
      checks.push({
        id: "project",
        title: "Project",
        status: "fail",
        detail: `taskwright.config.json does not load: ${error instanceof Error ? error.message : String(error)}`,
        fix: "Install the plugins it lists (npm install <package>) or fix the file",
      });
    }
  } else {
    checks.push({
      id: "project",
      title: "Project",
      status: "skip",
      detail: "no taskwright.config.json here (only needed for `taskwright run`)",
      fix: "taskwright init",
    });
  }

  const web = p.resolvePackage(WEB);
  checks.push({
    id: "web-driver",
    title: "Web driver",
    status: web ? "ok" : "warn",
    detail: web ? `${WEB} found` : `${WEB} not installed (needed for web pages)`,
    ...(web ? {} : { fix: `npm install -g ${WEB} playwright` }),
  });
  if (web) {
    const chromium = await p.chromium();
    checks.push({
      id: "chromium",
      title: "Playwright Chromium",
      status: chromium ? "ok" : "warn",
      detail: chromium ?? "does not start or is not installed (needed to open web pages)",
      ...(chromium ? {} : { fix: "npx playwright install chromium" }),
    });
  }

  const desktop = p.resolvePackage(DESKTOP);
  checks.push({
    id: "desktop-driver",
    title: "Desktop driver",
    status: desktop ? "ok" : "warn",
    detail: desktop ? `${DESKTOP} found` : `${DESKTOP} not installed (needed for desktop apps)`,
    ...(desktop ? {} : { fix: `npm install -g ${DESKTOP}` }),
  });
  if (desktop && p.platform === "darwin") {
    const permissions = await p.desktopPermissions();
    const granted = permissions?.accessibility === "granted";
    checks.push({
      id: "macos-accessibility",
      title: "macOS Accessibility permission",
      status: granted ? "ok" : "warn",
      detail: granted ? "granted" : `${permissions?.accessibility ?? "unknown"} (needed to drive desktop apps)`,
      ...(granted
        ? {}
        : {
            fix: "System Settings > Privacy & Security > Accessibility: allow the terminal or app that runs Taskwright",
          }),
    });
    const screen = permissions?.screenRecording === "granted";
    checks.push({
      id: "macos-screen-recording",
      title: "macOS Screen Recording permission",
      status: screen ? "ok" : "warn",
      detail: screen
        ? "granted"
        : `${permissions?.screenRecording ?? "unknown"} (only for desktop screenshots: in traces and screenshot())`,
      ...(screen
        ? {}
        : { fix: "System Settings > Privacy & Security > Screen Recording: allow it, then restart that app" }),
    });
  }

  const python = p.pythonSdk();
  checks.push({
    id: "python-sdk",
    title: "Python SDK",
    status: python ? "ok" : "skip",
    detail: python ? `taskwright ${python} imports` : "not installed (only needed for flows written in Python)",
    ...(python ? {} : { fix: "pip install taskwright  (the name is provisional until the alpha)" }),
  });
  return checks;
}

const SYMBOL: Record<DoctorStatus, string> = { ok: "✓", warn: "!", fail: "✗", skip: "-" };

export function formatDoctor(checks: readonly DoctorCheck[]): string[] {
  const lines = ["taskwright doctor"];
  for (const c of checks) {
    lines.push(`  ${SYMBOL[c.status]} ${c.title}: ${c.detail}`);
    if (c.fix && c.status !== "ok") lines.push(`      fix: ${c.fix}`);
  }
  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => c.status === "warn").length;
  lines.push(
    failed > 0
      ? `${failed} required check${failed === 1 ? "" : "s"} failed.`
      : `Ready.${warned > 0 ? ` ${warned} optional item${warned === 1 ? "" : "s"} to look at above.` : ""}`,
  );
  return lines;
}

/** The real machine. */
export function machineProbes(
  cwd: string,
  loadProjectDrivers: () => Promise<string[]>,
  options: { offline?: boolean } = {},
): DoctorProbes {
  const here = dirname(fileURLToPath(import.meta.url));
  const cliPackage = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as { version: string };
  return {
    nodeVersion: process.version,
    platform: process.platform,
    cliVersion: cliPackage.version,
    hasProjectConfig: () => existsSync(join(cwd, "taskwright.config.json")),
    loadProjectDrivers,
    resolvePackage: (name) => resolvePluginPackage(name, cwd),
    async chromium() {
      const entry = resolvePluginPackage(WEB, cwd);
      if (!entry) return undefined;
      try {
        // Playwright as the web driver itself resolves it, from the driver package's own folder.
        const playwrightEntry = createRequire(entry).resolve("playwright");
        type Chromium = { launch(o: { headless: boolean; timeout: number }): Promise<{ close(): Promise<void> }> };
        // Playwright is CommonJS: imported from ESM, its exports sit on `default`.
        const mod = (await import(pathToFileURL(playwrightEntry).href)) as {
          chromium?: Chromium;
          default?: { chromium?: Chromium };
        };
        const chromium = mod.chromium ?? mod.default?.chromium;
        if (!chromium) return undefined;
        // What the driver does (headless Chromium, or Playwright's headless shell): start it and close it again.
        const browser = await chromium.launch({ headless: true, timeout: 30_000 });
        await browser.close();
        return "headless Chromium starts";
      } catch {
        return undefined;
      }
    },
    async desktopPermissions() {
      const entry = resolvePluginPackage(DESKTOP, cwd);
      if (!entry) return undefined;
      try {
        const mod = (await import(pathToFileURL(entry).href)) as {
          createAgentDesktopProvider(): {
            getPermissions(): Promise<{ accessibility: string; screenRecording: string }>;
            dispose?(): Promise<void> | void;
          };
        };
        const provider = mod.createAgentDesktopProvider();
        try {
          return await provider.getPermissions();
        } finally {
          await provider.dispose?.();
        }
      } catch {
        return undefined;
      }
    },
    async nodeReleases() {
      if (options.offline) return undefined;
      // Public release metadata only: nothing about this machine or project is sent.
      try {
        const res = await fetch("https://nodejs.org/dist/index.json", { signal: AbortSignal.timeout(5_000) });
        if (!res.ok) return undefined;
        const list = (await res.json()) as { version?: unknown; security?: unknown }[];
        return list.flatMap((r) =>
          typeof r.version === "string" ? [{ version: r.version, security: r.security === true }] : [],
        );
      } catch {
        return undefined;
      }
    },
    pythonSdk() {
      for (const python of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) {
        try {
          return execFileSync(
            python,
            ["-c", "import importlib.metadata as m, taskwright; print(m.version('taskwright'))"],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 },
          ).trim();
        } catch {
          // try the next name
        }
      }
      return undefined;
    },
  };
}
