import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { formatDoctor, nodeSatisfies, runDoctor, type DoctorProbes } from "./commands/doctor.js";
import { runCli } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const cliPackageDir = join(here, "..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function healthy(overrides: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    nodeVersion: "v22.13.0",
    platform: "darwin",
    cliVersion: "0.0.0",
    hasProjectConfig: () => true,
    loadProjectDrivers: () => Promise.resolve(["playwright"]),
    resolvePackage: (name) => `/node_modules/${name}/dist/index.js`,
    chromium: () => Promise.resolve("/browsers/chromium"),
    desktopPermissions: () => Promise.resolve({ accessibility: "granted", screenRecording: "granted" }),
    pythonSdk: () => "0.0.0",
    ...overrides,
  };
}

async function capture(argv: string[], cwd: string) {
  const lines: string[] = [];
  const code = await runCli(argv, { cwd, stdout: (l) => lines.push(l), stderr: (l) => lines.push(l) });
  return { code, text: lines.join("\n") };
}

describe("taskwright doctor (PH1-T43)", () => {
  it("compares Node.js versions against 22.13", () => {
    expect(nodeSatisfies("v22.13.0")).toBe(true);
    expect(nodeSatisfies("v22.12.9")).toBe(false);
    expect(nodeSatisfies("v23.0.0")).toBe(true);
    expect(nodeSatisfies("v20.18.1")).toBe(false);
  });

  it("passes every check on a healthy machine", async () => {
    const checks = await runDoctor(healthy());
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ["node", "ok"],
      ["cli", "ok"],
      ["project", "ok"],
      ["web-driver", "ok"],
      ["chromium", "ok"],
      ["desktop-driver", "ok"],
      ["macos-accessibility", "ok"],
      ["macos-screen-recording", "ok"],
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
    expect(byId.get("node")).toMatchObject({ status: "fail", fix: expect.stringContaining("22.13") });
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
    expect(byId.get("project")).toMatchObject({ status: "skip", fix: "taskwright init" });
    expect(byId.get("chromium")).toMatchObject({ status: "warn", fix: "npx playwright install chromium" });
    expect(byId.get("desktop-driver")).toMatchObject({
      status: "warn",
      fix: "npm install -g @taskwright/provider-agent-desktop",
    });
    expect(byId.has("macos-accessibility")).toBe(false); // no desktop driver, nothing to ask about
    expect(byId.get("python-sdk")?.status).toBe("skip");
    expect(checks.some((c) => c.status === "fail")).toBe(false);
    expect(formatDoctor(checks).join("\n")).toContain("      fix: npx playwright install chromium");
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

  it("runs for real in an init'ed project: loads its plugins, finds the drivers, writes nothing", async () => {
    // Inside the CLI package, so the project's plugins resolve as they would after `npm install`.
    const project = mkdtempSync(join(cliPackageDir, ".doctor-test-"));
    dirs.push(project);
    writeFileSync(
      join(project, "taskwright.config.json"),
      JSON.stringify({ plugins: ["@taskwright/secrets-env", "@taskwright/provider-playwright"] }),
    );
    const json = await capture(["doctor", "--json"], project);
    expect(json.code, json.text).toBe(0);
    const report = JSON.parse(json.text) as { ok: boolean; checks: { id: string; status: string; detail: string }[] };
    expect(report.ok).toBe(true);
    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get("node")?.status).toBe("ok");
    expect(byId.get("project")).toMatchObject({ status: "ok", detail: expect.stringContaining("playwright") });
    expect(byId.get("web-driver")?.status).toBe("ok");
    expect(byId.get("desktop-driver")?.status).toBe("ok");
    expect(readdirSync(project)).toEqual(["taskwright.config.json"]); // no journal or anything else written

    const text = await capture(["doctor"], project);
    expect(text.code).toBe(0);
    expect(text.text).toMatch(/^taskwright doctor\n {2}✓ Node\.js: v\d+/);
  });

  it("exits 1 when the project's plugins cannot be loaded", async () => {
    const project = mkdtempSync(join(tmpdir(), "tw-doctor-"));
    dirs.push(project);
    writeFileSync(join(project, "taskwright.config.json"), JSON.stringify({ plugins: ["@acme/not-installed"] }));
    const res = await capture(["doctor"], project);
    expect(res.code).toBe(1);
    expect(res.text).toContain("✗ Project: taskwright.config.json does not load");
    expect(res.text).toContain("@acme/not-installed");
  });
});
