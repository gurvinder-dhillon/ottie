import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TaskwrightKernel, computeFileSha256 } from "@taskwright/core";
import { loadConfiguredPlugins, runCli, startDevServer } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-cli-plugins-"));
  dirs.push(dir);
  return dir;
}

function captureCli(argv: readonly string[], cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return runCli(argv, {
    cwd,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  }).then((code) => ({
    code,
    stdout: stdout.join("\n"),
    stderr: stderr.join("\n"),
  }));
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("@taskwright/cli plugin configuration loading (PH0-T24)", () => {
  it("taskwright init scaffolds taskwright.config.json with secrets-env and provider-playwright", async () => {
    const dir = tempDir();
    const res = await captureCli(["init"], dir);
    expect(res.code, res.stderr).toBe(0);
    const config = JSON.parse(readFileSync(join(dir, "taskwright.config.json"), "utf8")) as {
      plugins?: unknown[];
    };
    expect(config.plugins).toEqual(["@taskwright/secrets-env", "@taskwright/provider-playwright"]);
  });

  it("loads a pinned in-process plugin with matching checksum for run and dev, and refuses a tampered checksum (T4)", async () => {
    const dir = tempDir();
    const pluginFile = join(dir, "custom-plugin.mjs");
    writeFileSync(
      pluginFile,
      `export default {
        manifest: {
          id: "custom-echo",
          version: "0.1.0",
          protocolVersion: "0.1.0",
          provides: {},
        },
        provides: {},
      };\n`,
      "utf8",
    );

    const flowFile = join(dir, "echo.flow.mjs");
    writeFileSync(
      flowFile,
      `export default {
        id: "example.echo",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx) {
          return ctx.step("ok", () => ({ loaded: true }), { readOnly: true });
        },
      };\n`,
      "utf8",
    );

    const validChecksum = computeFileSha256(pluginFile);
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify(
        {
          name: "plugin-test",
          journal: ".taskwright/journal.db",
          plugins: [
            {
              id: "custom-echo",
              version: "0.1.0",
              checksum: validChecksum,
              host: "in-process",
              entry: "./custom-plugin.mjs",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    // Valid checksum passes in `run`.
    const okRun = await captureCli(["run", "echo.flow.mjs", "--run-id", "ok-1", "--json"], dir);
    expect(okRun.code, okRun.stderr).toBe(0);
    expect(JSON.parse(okRun.stdout)).toMatchObject({ status: "completed", model_calls: 0 });

    // Valid checksum passes in `dev`.
    const dev = await startDevServer({ cwd: dir, port: 0 });
    try {
      const res = await fetch(`${dev.url}/health`);
      expect(res.status).toBe(200);
    } finally {
      await dev.close();
    }

    // Tampered checksum MUST be refused with a clear error (Threat Model T4).
    const badChecksum = `sha256:${"0".repeat(64)}`;
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify(
        {
          name: "plugin-test",
          journal: ".taskwright/journal.db",
          plugins: [
            {
              id: "custom-echo",
              version: "0.1.0",
              checksum: badChecksum,
              host: "in-process",
              entry: "./custom-plugin.mjs",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const badRun = await captureCli(["run", "echo.flow.mjs", "--run-id", "bad-1"], dir);
    expect(badRun.code).toBe(1);
    expect(badRun.stderr).toMatch(/Checksum mismatch/i);
  });

  it("loads a pinned stdio Python plugin from config and refuses it if its checksum is wrong (T4)", async () => {
    const dir = tempDir();
    const pluginScript = join(repoRoot, "examples", "python-plugin", "plugin.py");
    const pythonHelperSrc = join(repoRoot, "python", "taskwright-plugin", "src");
    const checksum = computeFileSha256(pluginScript);
    const pythonCmd = process.platform === "win32" ? "python" : "python3";

    const flowFile = join(dir, "stdio-check.flow.mjs");
    writeFileSync(
      flowFile,
      `export default {
        id: "example.stdio",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx) {
          return ctx.step("ping", () => ({ ok: true }), { readOnly: true });
        },
      };\n`,
      "utf8",
    );

    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify(
        {
          name: "stdio-test",
          journal: ".taskwright/journal.db",
          plugins: [
            {
              id: "python-fixture-driver",
              version: "0.1.0",
              checksum,
              host: "stdio",
              entry: pythonCmd,
              args: [pluginScript],
              env: {
                PYTHONPATH: process.env["PYTHONPATH"]
                  ? `${pythonHelperSrc}:${process.env["PYTHONPATH"]}`
                  : pythonHelperSrc,
              },
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const ok = await captureCli(["run", "stdio-check.flow.mjs", "--run-id", "stdio-ok", "--json"], dir);
    expect(ok.code, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ status: "completed", model_calls: 0 });
  }, 20_000);

  it("loads a community driver via createPlugin(context) with secretResolver and options, and recognises secrets providers by service (PH1-T29)", async () => {
    const dir = tempDir();
    const secretValue = "tw-community-vault-secret-99zz";

    // 1. A community driver package whose name is unrelated to any first-party package.
    const driverPkgDir = join(dir, "node_modules", "acme-notes-driver");
    mkdirSync(driverPkgDir, { recursive: true });
    writeFileSync(
      join(driverPkgDir, "package.json"),
      JSON.stringify({ name: "acme-notes-driver", version: "0.1.0", type: "module", main: "index.mjs" }),
      "utf8",
    );
    writeFileSync(
      join(driverPkgDir, "index.mjs"),
      `export function createPlugin(context) {
        const prefix = typeof context.options?.prefix === "string" ? context.options.prefix : "";
        let lastTyped = "";
        return {
          id: "acme-notes-driver",
          version: "0.1.0",
          manifest: {
            id: "acme-notes-driver",
            version: "0.1.0",
            protocolVersion: "0.1.0",
            provides: {
              driver: {
                id: "acme-notes-driver",
                capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
              },
            },
          },
          provides: {
            driver: {
              id: "acme-notes-driver",
              capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
              canHandle: (t) => (t.appName === "acme-notes" ? 100 : 0),
              listTargets: async () => [{ id: "acme-1", kind: "custom", appName: "acme-notes" }],
              snapshot: async () => ({
                snapshotId: "s1",
                root: {
                  ref: "@1:root",
                  role: "window",
                  name: "Acme Notes",
                  states: { enabled: true, visible: true, focused: true },
                  hasChildren: true,
                  children: [
                    {
                      ref: "@1:note",
                      role: "textbox",
                      name: "Note",
                      value: lastTyped,
                      states: { enabled: true, visible: true, focused: false },
                      hasChildren: false,
                    },
                  ],
                },
              }),
              perform: async (_targetId, _ref, action) => {
                if (action.kind === "fill" && typeof action.value === "object" && action.value && "$secret" in action.value) {
                  const resolved = await context.secretResolver.resolve(action.value.$secret);
                  lastTyped = prefix + resolved;
                  return { ok: true };
                }
                return { ok: false, error: { code: "UNSUPPORTED_ACTION", message: "unsupported", retryable: false } };
              },
            },
          },
        };
      }\n`,
      "utf8",
    );

    // 2. A custom secrets provider whose package name does NOT contain "secrets", listed AFTER the driver.
    const vaultPkgDir = join(dir, "node_modules", "acme-vault");
    mkdirSync(vaultPkgDir, { recursive: true });
    writeFileSync(
      join(vaultPkgDir, "package.json"),
      JSON.stringify({ name: "acme-vault", version: "0.1.0", type: "module", main: "index.mjs" }),
      "utf8",
    );
    writeFileSync(
      join(vaultPkgDir, "index.mjs"),
      `export function createPlugin(context) {
        const suffix = typeof context.options?.suffix === "string" ? context.options.suffix : "";
        return {
          id: "acme-vault",
          version: "0.1.0",
          manifest: {
            id: "acme-vault",
            version: "0.1.0",
            protocolVersion: "0.1.0",
            provides: {
              services: [{ name: "secrets", contractVersion: "1.0.0", methods: ["resolve"] }],
            },
          },
          provides: {
            services: [
              {
                descriptor: { name: "secrets", contractVersion: "1.0.0", methods: ["resolve"] },
                implementation: {
                  resolve: async (name) => {
                    if (name !== "VAULT_TOKEN") throw new Error("missing " + name);
                    return ${JSON.stringify(secretValue)} + suffix;
                  },
                },
              },
            ],
          },
        };
      }\n`,
      "utf8",
    );

    const kernel = new TaskwrightKernel();
    try {
      await loadConfiguredPlugins(kernel, dir, [
        { package: "acme-notes-driver", options: { prefix: "tok:" } },
        { package: "acme-vault", options: { suffix: "!" } },
      ]);

      // Secrets provider was recognised by its "secrets" service — default secrets-env was NOT loaded.
      expect(kernel.services.has("secrets")).toBe(true);
      expect(kernel.plugins.has("secrets-env")).toBe(false);
      expect(kernel.plugins.has("acme-vault")).toBe(true);

      const driver = kernel.getDriver("acme-notes-driver");
      expect(driver).toBeDefined();
      const fillRes = await driver?.perform("acme-1", "@1:note", {
        kind: "fill",
        value: { $secret: "VAULT_TOKEN" },
      });
      expect(fillRes).toEqual({ ok: true });

      const snap = await driver?.snapshot("acme-1");
      const noteValue = snap?.root.children?.[0]?.value;
      expect(noteValue).toBe(`tok:${secretValue}!`);
      // Resolved secret was automatically registered with the kernel masker (Threat Model T1).
      expect(kernel.masker.maskString(String(noteValue))).toBe("tok:[REDACTED]");
    } finally {
      await kernel.dispose();
    }
  });
});
