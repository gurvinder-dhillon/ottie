import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  findJavaRuntimes,
  formatDoctor,
  nodeSatisfies,
  pendingNodeSecurity,
  runDoctor,
  type DoctorProbes,
} from "./commands/doctor.js";
import { runCli } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const cliPackageDir = join(here, "..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function healthy(overrides: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    nodeVersion: "v22.18.0",
    platform: "darwin",
    cliVersion: "0.0.0",
    hasProjectConfig: () => true,
    loadProjectDrivers: () => Promise.resolve(["playwright"]),
    resolvePackage: (name) => `/node_modules/${name}/dist/index.js`,
    chromium: () => Promise.resolve("/browsers/chromium"),
    desktopPermissions: () => Promise.resolve({ accessibility: "granted", screenRecording: "granted" }),
    pythonSdk: () => "0.0.0",
    nodeReleases: () => Promise.resolve([{ version: "v22.18.0", security: false }]),
    javaRuntimes: () => [{ source: "JAVA_HOME", path: "/jdk/21", version: "21.0.5" }],
    ...overrides,
  };
}

async function capture(argv: string[], cwd: string) {
  const lines: string[] = [];
  const code = await runCli(argv, { cwd, stdout: (l) => lines.push(l), stderr: (l) => lines.push(l) });
  return { code, text: lines.join("\n") };
}

describe("ottie doctor (PH1-T43)", () => {
  it("compares Node.js versions against 22.18 (TypeScript flows run directly from 22.18)", () => {
    expect(nodeSatisfies("v22.18.0")).toBe(true);
    expect(nodeSatisfies("v22.13.0")).toBe(false);
    expect(nodeSatisfies("v22.12.9")).toBe(false);
    expect(nodeSatisfies("v23.0.0")).toBe(true);
    expect(nodeSatisfies("v20.18.1")).toBe(false);
  });

  it("passes every check on a healthy machine", async () => {
    const checks = await runDoctor(healthy());
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ["node", "ok"],
      ["node-security", "ok"],
      ["cli", "ok"],
      ["project", "ok"],
      ["web-driver", "ok"],
      ["chromium", "ok"],
      ["desktop-driver", "ok"],
      ["macos-accessibility", "ok"],
      ["macos-screen-recording", "ok"],
      ["java-driver", "ok"],
      ["java-runtime", "ok"],
      ["python-sdk", "ok"],
    ]);
    expect(formatDoctor(checks).at(-1)).toBe("Ready.");
  });

  it("fails on an old Node.js and a project that does not load, with the fix for each", async () => {
    const checks = await runDoctor(
      healthy({
        nodeVersion: "v20.18.1",
        loadProjectDrivers: () => Promise.reject(new Error("Cannot find package '@acme/driver'")),
      }),
    );
    const byId = new Map(checks.map((c) => [c.id, c]));
    expect(byId.get("node")).toMatchObject({ status: "fail", fix: expect.stringContaining("22.18") });
    expect(byId.get("project")).toMatchObject({ status: "fail", detail: expect.stringContaining("@acme/driver") });
    const text = formatDoctor(checks).join("\n");
    expect(text).toContain("✗ Node.js: v20.18.1");
    expect(text).toContain("2 required checks failed.");
  });

  it("warns, with the exact command, for what is optional", async () => {
    const checks = await runDoctor(
      healthy({
        hasProjectConfig: () => false,
        resolvePackage: (name) => (name.endsWith("playwright") ? "/x.js" : undefined),
        chromium: () => Promise.resolve(undefined),
        pythonSdk: () => undefined,
      }),
    );
    const byId = new Map(checks.map((c) => [c.id, c]));
    expect(byId.get("project")).toMatchObject({ status: "skip", fix: "ottie init" });
    expect(byId.get("chromium")).toMatchObject({ status: "warn", fix: "npx playwright install chromium" });
    expect(byId.get("desktop-driver")).toMatchObject({
      status: "warn",
      fix: "npm install -g @ottie-ai/provider-agent-desktop",
    });
    expect(byId.has("macos-accessibility")).toBe(false); // no desktop driver, nothing to ask about
    expect(byId.get("python-sdk")?.status).toBe("skip");
    expect(checks.some((c) => c.status === "fail")).toBe(false);
    expect(formatDoctor(checks).join("\n")).toContain("      fix: npx playwright install chromium");
  });

  it("warns when a newer release of the same Node.js line fixes security issues (PH1-T23)", async () => {
    const releases = [
      { version: "v24.2.0", security: true }, // another line: not this user's concern here
      { version: "v22.20.1", security: false },
      { version: "v22.19.0", security: true },
      { version: "v22.18.0", security: false },
    ];
    expect(pendingNodeSecurity("v22.18.0", releases)).toBe("v22.20.1"); // the newest of the line, past the fix
    expect(pendingNodeSecurity("v22.19.0", releases)).toBeUndefined(); // already has the fix
    expect(pendingNodeSecurity("v23.1.0", releases)).toBeUndefined();

    const checks = await runDoctor(healthy({ nodeReleases: () => Promise.resolve(releases) }));
    expect(checks.find((c) => c.id === "node-security")).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("v22.20.1"),
      fix: expect.stringContaining("v22.20.1"),
    });
    expect(checks.some((c) => c.status === "fail")).toBe(false); // a warning, never a failure

    const offline = await runDoctor(healthy({ nodeReleases: () => Promise.resolve(undefined) }));
    expect(offline.find((c) => c.id === "node-security")).toMatchObject({ status: "skip" });
  });

  it("reports missing macOS permissions only on macOS", async () => {
    const denied = () => Promise.resolve({ accessibility: "denied", screenRecording: "not-determined" });
    const mac = await runDoctor(healthy({ desktopPermissions: denied }));
    expect(mac.find((c) => c.id === "macos-accessibility")).toMatchObject({
      status: "warn",
      fix: expect.stringContaining("Privacy & Security > Accessibility"),
    });
    expect(mac.find((c) => c.id === "macos-screen-recording")?.status).toBe("warn");
    const linux = await runDoctor(healthy({ platform: "linux", desktopPermissions: denied }));
    expect(linux.some((c) => c.id.startsWith("macos-"))).toBe(false);
  });

  it("reports the Linux accessibility bus only on Linux (PH1-T06)", async () => {
    const down = () => Promise.resolve({ accessibility: "denied", screenRecording: "unknown" });
    const linux = await runDoctor(healthy({ platform: "linux", desktopPermissions: down }));
    expect(linux.find((c) => c.id === "linux-accessibility-bus")).toMatchObject({
      status: "warn",
      fix: expect.stringContaining("at-spi2-core"),
    });
    const up = await runDoctor(healthy({ platform: "linux" }));
    expect(up.find((c) => c.id === "linux-accessibility-bus")).toMatchObject({ status: "ok", detail: "answers" });
    const mac = await runDoctor(healthy());
    expect(mac.some((c) => c.id === "linux-accessibility-bus")).toBe(false);
  });

  it("reports Java runtimes from JAVA_HOME and the PATH by reading their release files, never running Java (PH2-T11)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "tw-doctor-java-")));
    dirs.push(root);
    const jdk8 = join(root, "jdk8");
    const jdk21 = join(root, "jdk21");
    for (const [home, version] of [
      [jdk8, "1.8.0_432"],
      [jdk21, "21.0.5"],
    ] as const) {
      mkdirSync(join(home, "bin"), { recursive: true });
      writeFileSync(join(home, "release"), `IMPLEMENTOR="Test"\nJAVA_VERSION="${version}"\n`);
      // Not a runnable Java: doctor must only look at it.
      writeFileSync(join(home, "bin", process.platform === "win32" ? "java.exe" : "java"), "not a program");
    }
    const bin = join(root, "bin");
    mkdirSync(bin);
    const exe = process.platform === "win32" ? "java.exe" : "java";
    symlinkSync(join(jdk21, "bin", exe), join(bin, exe));
    const pathVar = [join(root, "empty"), bin, join(jdk8, "bin")].join(process.platform === "win32" ? ";" : ":");
    expect(findJavaRuntimes({ JAVA_HOME: jdk8, PATH: pathVar }, process.platform)).toEqual([
      { source: "JAVA_HOME", path: jdk8, version: "1.8.0_432" },
      { source: "PATH", path: jdk21, version: "21.0.5" }, // the first java on the PATH, through its symlink
    ]);
    // A launcher with no release file (the macOS /usr/bin/java stub) is listed with no version.
    const stub = join(root, "stub");
    mkdirSync(join(stub, "bin"), { recursive: true });
    writeFileSync(join(stub, "bin", exe), "stub");
    expect(findJavaRuntimes({ PATH: join(stub, "bin") }, process.platform)).toEqual([
      { source: "PATH", path: join(stub, "bin", exe) },
    ]);

    const none = await runDoctor(healthy({ javaRuntimes: () => [] }));
    expect(none.find((c) => c.id === "java-runtime")).toMatchObject({
      status: "skip",
      fix: expect.stringContaining("javaHome"),
    });
    const noDriver = await runDoctor(
      healthy({ resolvePackage: (n) => (n.endsWith("provider-java") ? undefined : "/x.js") }),
    );
    expect(noDriver.find((c) => c.id === "java-driver")).toMatchObject({
      status: "skip",
      fix: "npm install -g @ottie-ai/provider-java",
    });
    expect(noDriver.some((c) => c.id === "java-runtime")).toBe(false);
  });

  it("runs for real in an init'ed project: loads its plugins, finds the drivers, writes nothing", async () => {
    // Inside the CLI package, so the project's plugins resolve as they would after `npm install`.
    const project = mkdtempSync(join(cliPackageDir, ".doctor-test-"));
    dirs.push(project);
    writeFileSync(
      join(project, "ottie.config.json"),
      JSON.stringify({ plugins: ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright"] }),
    );
    const json = await capture(["doctor", "--json", "--offline"], project);
    expect(json.code, json.text).toBe(0);
    const report = JSON.parse(json.text) as { ok: boolean; checks: { id: string; status: string; detail: string }[] };
    expect(report.ok).toBe(true);
    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get("node")?.status).toBe("ok");
    expect(byId.get("project")).toMatchObject({ status: "ok", detail: expect.stringContaining("playwright") });
    expect(byId.get("web-driver")?.status).toBe("ok");
    expect(byId.get("desktop-driver")?.status).toBe("ok");
    expect(readdirSync(project)).toEqual(["ottie.config.json"]); // no journal or anything else written

    const text = await capture(["doctor", "--offline"], project);
    expect(text.code).toBe(0);
    expect(text.text).toMatch(/^ottie doctor\n {2}✓ Node\.js: v\d+/);
  }, 60_000); // it starts headless Chromium twice: seconds on a CI runner, beyond the 5 s default

  it("exits 1 when the project's plugins cannot be loaded", async () => {
    const project = mkdtempSync(join(tmpdir(), "tw-doctor-"));
    dirs.push(project);
    writeFileSync(join(project, "ottie.config.json"), JSON.stringify({ plugins: ["@acme/not-installed"] }));
    const res = await capture(["doctor", "--offline"], project);
    expect(res.code).toBe(1);
    expect(res.text).toContain("✗ Project: ottie.config.json does not load");
    expect(res.text).toContain("@acme/not-installed");
  });
});
