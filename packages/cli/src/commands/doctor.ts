// SPDX-License-Identifier: Apache-2.0
// `ottie doctor` (PH1-T43): checks this machine and project, and prints the exact fix for anything missing.
// Node.js 22.18 or later is required (the kernel uses node:sqlite, and 22.18 runs TypeScript flows directly); everything else depends on what you automate, so
// it is reported as a warning with its fix rather than a failure. The install script ends by running it, and people
// following the manual install run it themselves.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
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
  /** The Python SDK's version if `import ottie` works, `undefined` if Python or the SDK is missing. */
  pythonSdk(): string | undefined;
  /** Node.js releases (nodejs.org/dist/index.json), `undefined` when offline or not asked (`--offline`). */
  nodeReleases(): Promise<readonly NodeRelease[] | undefined>;
  /**
   * Java runtimes found from `JAVA_HOME` and `java` on the `PATH`, read from their `release` files. Java is never
   * run: doctor must not start a JVM on the machine (PH2-T11).
   */
  javaRuntimes(): readonly JavaRuntime[];
}

/** A Java runtime doctor found without running it. */
export interface JavaRuntime {
  readonly source: "JAVA_HOME" | "PATH";
  readonly path: string;
  /** `JAVA_VERSION` from the runtime's `release` file; `undefined` when there is none (such as a launcher stub). */
  readonly version?: string;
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

export const MIN_NODE = [22, 18] as const;

export function nodeSatisfies(version: string, min: readonly [number, number] = MIN_NODE): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > min[0] || (major === min[0] && minor >= min[1]);
}

const WEB = "@ottie-ai/provider-playwright";
const DESKTOP = "@ottie-ai/provider-agent-desktop";
const JAVA = "@ottie-ai/provider-java";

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
  checks.push({ id: "cli", title: "Ottie CLI", status: "ok", detail: p.cliVersion });

  if (p.hasProjectConfig()) {
    try {
      const drivers = await p.loadProjectDrivers();
      checks.push({
        id: "project",
        title: "Project",
        status: "ok",
        detail: `ottie.config.json loads; drivers: ${drivers.length > 0 ? drivers.join(", ") : "none"}`,
      });
    } catch (error) {
      checks.push({
        id: "project",
        title: "Project",
        status: "fail",
        detail: `ottie.config.json does not load: ${error instanceof Error ? error.message : String(error)}`,
        fix: "Install the plugins it lists (npm install <package>) or fix the file",
      });
    }
  } else {
    checks.push({
      id: "project",
      title: "Project",
      status: "skip",
      detail: "no ottie.config.json here (only needed for `ottie run`)",
      fix: "ottie init",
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
            fix: "System Settings > Privacy & Security > Accessibility: allow the terminal or app that runs Ottie",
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
  if (desktop && p.platform === "linux") {
    // agent-desktop reports "granted" when the AT-SPI registry answers on the session's accessibility bus (PH1-T06).
    const permissions = await p.desktopPermissions();
    const granted = permissions?.accessibility === "granted";
    checks.push({
      id: "linux-accessibility-bus",
      title: "Linux accessibility bus (AT-SPI)",
      status: granted ? "ok" : "warn",
      detail: granted
        ? "answers"
        : `${permissions?.accessibility ?? "unknown"} (needed to drive desktop apps; run Ottie inside the desktop session)`,
      ...(granted
        ? {}
        : {
            fix: "install at-spi2-core and run Ottie from a terminal in your desktop session (it needs DISPLAY or WAYLAND_DISPLAY and the session bus); restart apps opened before the bus",
          }),
    });
  }

  const java = p.resolvePackage(JAVA);
  checks.push({
    id: "java-driver",
    title: "Java driver",
    status: java ? "ok" : "skip",
    detail: java ? `${JAVA} found` : `${JAVA} not installed (only needed for Java Swing and AWT apps)`,
    ...(java ? {} : { fix: `npm install -g ${JAVA}` }),
  });
  if (java) {
    const runtimes = p.javaRuntimes();
    const known = runtimes.filter((r) => r.version !== undefined);
    checks.push({
      id: "java-runtime",
      title: "Java runtimes",
      status: known.length > 0 ? "ok" : "skip",
      detail:
        runtimes.length > 0
          ? runtimes
              .map((r) => `${r.source}: ${r.version ? `Java ${r.version}` : "version unknown"} (${r.path})`)
              .join("; ")
          : "none found from JAVA_HOME or the PATH (fine when the app brings its own runtime)",
      ...(known.length > 0
        ? {}
        : { fix: "Set javaHome in the launch options, or JAVA_HOME, to the Java 8 or later runtime the app uses" }),
    });
  }

  const python = p.pythonSdk();
  checks.push({
    id: "python-sdk",
    title: "Python SDK",
    status: python ? "ok" : "skip",
    detail: python ? `ottie ${python} imports` : "not installed (only needed for flows written in Python)",
    ...(python ? {} : { fix: "pip install ottie" }),
  });
  return checks;
}

const SYMBOL: Record<DoctorStatus, string> = { ok: "✓", warn: "!", fail: "✗", skip: "-" };

export function formatDoctor(checks: readonly DoctorCheck[]): string[] {
  const lines = ["ottie doctor"];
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
    hasProjectConfig: () => existsSync(join(cwd, "ottie.config.json")),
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
    javaRuntimes: () => findJavaRuntimes(process.env, process.platform),
    pythonSdk() {
      for (const python of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) {
        try {
          return execFileSync(python, ["-c", "import importlib.metadata as m, ottie; print(m.version('ottie'))"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 15_000,
          }).trim();
        } catch {
          // try the next name
        }
      }
      return undefined;
    },
  };
}

/** Reads `JAVA_VERSION` from a runtime's `release` file, without running Java. */
function releaseVersion(home: string): string | undefined {
  try {
    return /^JAVA_VERSION="?([^"\n]+)"?/m.exec(readFileSync(join(home, "release"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

/** @internal Java runtimes from `JAVA_HOME` and the `PATH`, read from disk only. Exported for tests. */
export function findJavaRuntimes(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): JavaRuntime[] {
  const found: JavaRuntime[] = [];
  const seen = new Set<string>();
  const add = (source: JavaRuntime["source"], home: string, path: string) => {
    const version = releaseVersion(home);
    const key = version ? home : path;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ source, path: version ? home : path, ...(version ? { version } : {}) });
  };
  const javaHome = env["JAVA_HOME"];
  if (javaHome) add("JAVA_HOME", javaHome, javaHome);
  const exe = platform === "win32" ? "java.exe" : "java";
  for (const dir of (env["PATH"] ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, exe);
    if (!existsSync(candidate)) continue;
    let real = candidate;
    try {
      real = realpathSync(candidate);
    } catch {
      // keep the path as found
    }
    add("PATH", dirname(dirname(real)), candidate);
    break; // the first java on the PATH is the one a launch would use
  }
  return found;
}
