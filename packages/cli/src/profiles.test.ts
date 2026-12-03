import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigSecretViolationError, loadProjectConfig, resolveEnvironmentProfile, runCli } from "./index.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-cli-profiles-"));
  dirs.push(dir);
  return dir;
}

async function captureCli(argv: readonly string[], cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, {
    cwd,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("@taskwright/cli environment profiles (PH1-T25)", () => {
  it("runs the same flow with a different secrets plugin per environment and records each run's environment", async () => {
    const dir = tempDir();
    const devSecret = "tw-dev-env-secret-11aa";
    const prodSecret = "tw-prod-vault-secret-99zz";
    const observedPath = join(dir, "observed-secrets.jsonl");

    // 1. A custom driver package that resolves `{ $secret: "PORTAL_KEY" }` and records which backend value arrived.
    const driverDir = join(dir, "node_modules", "acme-profile-driver");
    mkdirSync(driverDir, { recursive: true });
    writeFileSync(
      join(driverDir, "package.json"),
      JSON.stringify({ name: "acme-profile-driver", version: "0.1.0", type: "module", main: "index.mjs" }),
      "utf8",
    );
    writeFileSync(
      join(driverDir, "index.mjs"),
      `import { appendFileSync } from "node:fs";
      export function createPlugin(context) {
        const obsPath = context.options?.observedPath;
        let lastBackend = "none";
        return {
          id: "playwright",
          version: "0.1.0",
          manifest: {
            id: "playwright",
            version: "0.1.0",
            protocolVersion: "0.1.0",
            provides: {
              driver: {
                id: "playwright",
                capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
              },
            },
          },
          provides: {
            driver: {
              id: "playwright",
              capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
              canHandle: (t) => (t.kind === "web" ? 100 : 0),
              listTargets: async () => [{ id: "web-1", kind: "web", url: "https://portal.test" }],
              openPage: async (url) => ({ id: "web-1", kind: "web", url }),
              closePage: async () => {},
              navigate: async () => {},
              snapshot: async () => ({
                snapshotId: "s1",
                root: {
                  ref: "@1:root",
                  role: "window",
                  name: "Portal",
                  states: { enabled: true, visible: true, focused: true },
                  hasChildren: true,
                  children: [
                    {
                      ref: "@1:key",
                      role: "textbox",
                      name: "API Key",
                      automationId: "api-key",
                      states: { enabled: true, visible: true, focused: false },
                      hasChildren: false,
                    },
                    {
                      ref: "@1:status",
                      role: "text",
                      name: "Status",
                      automationId: "status",
                      value: "backend:" + lastBackend,
                      states: { enabled: true, visible: true, focused: false },
                      hasChildren: false,
                    },
                  ],
                },
              }),
              perform: async (_targetId, ref, action) => {
                if (action.kind === "fill" && ref === "@1:key" && typeof action.value === "object" && "$secret" in action.value) {
                  const val = await context.secretResolver.resolve(action.value.$secret);
                  lastBackend = val.includes("vault") ? "vault" : "env";
                  if (typeof obsPath === "string") {
                    appendFileSync(obsPath, JSON.stringify({ backend: lastBackend, length: val.length }) + "\\n", "utf8");
                  }
                  return { ok: true };
                }
                if (action.kind === "read") {
                  return { ok: true, value: "backend:" + lastBackend };
                }
                return { ok: false, error: { code: "UNSUPPORTED_ACTION", message: "unsupported", retryable: false } };
              },
            },
          },
        };
      }\n`,
      "utf8",
    );

    // 2. A custom production vault secrets plugin (distinct from @taskwright/secrets-env).
    const vaultDir = join(dir, "node_modules", "acme-prod-vault");
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(
      join(vaultDir, "package.json"),
      JSON.stringify({ name: "acme-prod-vault", version: "0.1.0", type: "module", main: "index.mjs" }),
      "utf8",
    );
    writeFileSync(
      join(vaultDir, "index.mjs"),
      `export function createPlugin() {
        return {
          id: "acme-prod-vault",
          version: "0.1.0",
          manifest: {
            id: "acme-prod-vault",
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
                    if (name !== "PORTAL_KEY") throw new Error("not in vault: " + name);
                    return ${JSON.stringify(prodSecret)};
                  },
                },
              },
            ],
          },
        };
      }\n`,
      "utf8",
    );

    // 3. One workflow file — zero environment branches in flow code.
    writeFileSync(
      join(dir, "submit.flow.mjs"),
      `export default {
        id: "finance.profile-test",
        version: "1.0.0",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx) {
          const page = await ctx.web.open("https://portal.test");
          return ctx.step("submit", async () => {
            await page.locator("id=api-key").fill(ctx.secrets.ref("PORTAL_KEY"));
            return String(await page.locator("id=status").read());
          });
        },
      };\n`,
      "utf8",
    );

    // 4. Project config with dev (env secrets with prefix) and prod (custom vault).
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify(
        {
          name: "acme-finance",
          environment: "dev",
          plugins: [{ package: "acme-profile-driver", options: { observedPath } }],
          settings: { timeoutMs: 5000 },
          environments: {
            dev: {
              secrets: { package: "@taskwright/secrets-env", options: { prefix: "DEV_" } },
              settings: { portalUrl: "http://127.0.0.1:4100" },
            },
            prod: {
              secrets: "acme-prod-vault",
              settings: { portalUrl: "https://portal.acme.example" },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const prevEnv = process.env["DEV_PORTAL_KEY"];
    process.env["DEV_PORTAL_KEY"] = devSecret;
    try {
      const devRun = await captureCli(
        ["run", "submit.flow.mjs", "--env", "dev", "--run-id", "run-dev-1", "--json"],
        dir,
      );
      expect(devRun.code, devRun.stderr || devRun.stdout).toBe(0);
      expect(devRun.stdout).not.toContain(devSecret);
      expect(JSON.parse(devRun.stdout)).toMatchObject({
        runId: "run-dev-1",
        status: "completed",
        result: "backend:env",
        identity: { project: "acme-finance", environment: "dev" },
      });

      const prodRun = await captureCli(
        ["run", "submit.flow.mjs", "--env", "prod", "--run-id", "run-prod-1", "--json"],
        dir,
      );
      expect(prodRun.code, prodRun.stderr || prodRun.stdout).toBe(0);
      expect(prodRun.stdout).not.toContain(prodSecret);
      expect(JSON.parse(prodRun.stdout)).toMatchObject({
        runId: "run-prod-1",
        status: "completed",
        result: "backend:vault",
        identity: { project: "acme-finance", environment: "prod" },
      });

      // Verify runs can be filtered by environment (PH0-T23).
      const prodList = await captureCli(["runs", "--env", "prod", "--json"], dir);
      expect(prodList.code, prodList.stderr).toBe(0);
      expect((JSON.parse(prodList.stdout) as Array<{ runId: string }>).map((r) => r.runId)).toEqual(["run-prod-1"]);

      const devList = await captureCli(["runs", "--env", "dev", "--json"], dir);
      expect(devList.code, devList.stderr).toBe(0);
      expect((JSON.parse(devList.stdout) as Array<{ runId: string }>).map((r) => r.runId)).toEqual(["run-dev-1"]);
    } finally {
      if (prevEnv === undefined) delete process.env["DEV_PORTAL_KEY"];
      else process.env["DEV_PORTAL_KEY"] = prevEnv;
    }

    const lines = readFileSync(observedPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { backend: string });
    expect(lines.map((l) => l.backend)).toEqual(["env", "vault"]);
  });

  it("resolves per-environment journal and merged settings, and rejects unknown --env names", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify(
        {
          name: "acme-ops",
          environment: "dev",
          settings: { timeoutMs: 5000, region: "us-east" },
          environments: {
            dev: { journal: ".taskwright/dev.db" },
            staging: {
              journal: ".taskwright/staging.db",
              settings: { timeoutMs: 15000, portalUrl: "https://staging.acme.example" },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const staging = resolveEnvironmentProfile(dir, "staging");
    expect(staging.environment).toBe("staging");
    expect(staging.journal).toBe(".taskwright/staging.db");
    expect(staging.settings).toEqual({
      timeoutMs: 15000,
      region: "us-east",
      portalUrl: "https://staging.acme.example",
    });

    expect(() => resolveEnvironmentProfile(dir, "unknown-env")).toThrow(/Unknown environment "unknown-env"/);
  });

  it("refuses inline secret values in taskwright.config.json while allowing $secret references (Threat Model T1)", () => {
    const dir = tempDir();

    // 1. Plain string under a secret key in environment settings -> rejected.
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify({
        name: "bad-secret",
        environments: {
          prod: { settings: { apiKey: "sk-live-hardcoded-value" } },
        },
      }),
      "utf8",
    );
    expect(() => loadProjectConfig(dir)).toThrow(ConfigSecretViolationError);

    // 2. Inline options.env map in plugin config -> rejected.
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify({
        name: "bad-env-map",
        environments: {
          dev: {
            secrets: {
              package: "@taskwright/secrets-env",
              options: { env: { PORTAL_API_SECRET: "hardcoded-secret" } },
            },
          },
        },
      }),
      "utf8",
    );
    expect(() => loadProjectConfig(dir)).toThrow(ConfigSecretViolationError);

    // 3. Reference `{ "$secret": "PORTAL_API_KEY" }` + non-secret `prefix` -> accepted!
    writeFileSync(
      join(dir, "taskwright.config.json"),
      JSON.stringify({
        name: "good-refs",
        environments: {
          prod: {
            secrets: { package: "@taskwright/secrets-env", options: { prefix: "PROD_" } },
            settings: { apiKey: { $secret: "PORTAL_API_KEY" }, portalUrl: "https://portal.acme.example" },
          },
        },
      }),
      "utf8",
    );
    const loaded = loadProjectConfig(dir);
    expect(loaded.name).toBe("good-refs");
    expect(existsSync(join(dir, "taskwright.config.json"))).toBe(true);
  });
});
