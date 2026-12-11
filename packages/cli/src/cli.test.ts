import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { RunEventSchema } from "@ottie-ai/protocol";
import { runCli, startDevServer } from "./index.js";
import { cliVersion } from "./version.js";

const here = dirname(fileURLToPath(import.meta.url));
const cliBin = resolve(here, "../dist/bin.js");
const dirs: string[] = [];

const sdkDir = resolve(here, "../../sdk-ts");

/**
 * A temp folder whose projects resolve `@ottie-ai/sdk` to this checkout's SDK, as `npm install` would: the flows
 * `ottie init` writes import it.
 */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-cli-test-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules", "@ottie-ai"), { recursive: true });
  symlinkSync(sdkDir, join(dir, "node_modules", "@ottie-ai", "sdk"), "dir");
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

describe("ottie (PH0-T12)", () => {
  it("--version prints the package's version, not a placeholder (#222)", async () => {
    // The version comes from whichever package.json it is given: never a constant. (A temp file, not the CLI's own
    // package.json: other test files read that one in parallel.)
    const file = join(tempDir(), "package.json");
    writeFileSync(file, JSON.stringify({ name: "ottie", version: "9.8.7-alpha.6" }));
    expect(cliVersion(file)).toBe("9.8.7-alpha.6");
    // And `ottie --version` prints the CLI's own.
    const own = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    const result = await captureCli(["--version"], tempDir());
    expect(result.stdout.trim()).toBe(own.version);
  });

  it("every command answers --help with its own usage, and a usage error shows the same (#222)", async () => {
    const dir = tempDir();
    const help = await captureCli(["run", "--help"], dir);
    expect(help.code).toBe(0);
    for (const flag of ["--input-file", "--trace", "--update-lockfile", "--run-id"])
      expect(help.stdout).toContain(flag);
    expect(help.stdout).not.toContain("ottie runs");
    const missing = await captureCli(["run"], dir);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("--update-lockfile");
    for (const command of [
      "init",
      "runs",
      "trace",
      "fix",
      "test",
      "doctor",
      "dev",
      "kernel",
      "snapshot",
      "try",
      "close",
    ]) {
      const out = await captureCli([command, "--help"], dir);
      expect(out.code, command).toBe(0);
      expect(out.stdout, command).toContain(`ottie ${command}`);
    }
  });

  it("init scaffolds a project whose example test passes, and refuses overwrite without --force", async () => {
    const root = tempDir();
    const projectDir = join(root, "my-demo");

    const init = await captureCli(["init", "my-demo"], root);
    expect(init.code, init.stderr).toBe(0);
    expect(init.stdout).toContain("Initialized Ottie project");
    expect(existsSync(join(projectDir, "flows/hello.mjs"))).toBe(true);
    expect(existsSync(join(projectDir, "test/hello.test.mjs"))).toBe(true);
    expect(existsSync(join(projectDir, "ottie.config.json"))).toBe(true);
    // The real example (PH1-T20): a flow on the SDK, the demo portal it automates, its input, test and README.
    for (const file of [
      "flows/submit-invoice.ts",
      "demo/invoice.html",
      "inputs/invoice.json",
      "test/submit-invoice.test.ts",
      "README.md",
      "tsconfig.json",
    ]) {
      expect(existsSync(join(projectDir, file)), file).toBe(true);
    }
    const pkg = JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.devDependencies)).toEqual(["ottie"]); // the CLI at the SDK's version (#222)
    expect(Object.keys(pkg.dependencies)).toEqual([
      "@ottie-ai/sdk",
      "@ottie-ai/provider-playwright",
      "@ottie-ai/secrets-env",
    ]);

    // The scaffolded project's own example test passes out of the box.
    const testOut = execFileSync(process.execPath, ["--test", "test/hello.test.mjs"], {
      cwd: projectDir,
      encoding: "utf8",
    });
    expect(testOut).toContain("hello workflow");

    // Refuses to overwrite without --force.
    const again = await captureCli(["init", "my-demo"], root);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("Refusing to overwrite");

    // Overwrites when --force is passed.
    const forced = await captureCli(["init", "my-demo", "--force"], root);
    expect(forced.code, forced.stderr).toBe(0);
  });

  it("run executes a flow, prints run id and model_calls == 0, and runs lists & inspects it", async () => {
    const dir = tempDir();
    expect((await captureCli(["init"], dir)).code).toBe(0);

    // Run the scaffolded flow in human-readable mode.
    const run1 = await captureCli(["run", "flows/hello.mjs", "--input", '{"name":"Ottie"}'], dir);
    expect(run1.code, run1.stderr).toBe(0);
    expect(run1.stdout).toMatch(/run_id: run_[0-9a-z]{26}/);
    expect(run1.stdout).toContain("status: completed");
    expect(run1.stdout).toContain("model_calls: 0");
    expect(run1.stdout).toContain('"greeting":"Hello, Ottie!"');

    // Run with an explicit --run-id, --json, and --events.
    const run2 = await captureCli(
      ["run", "flows/hello.mjs", "--input", '{"name":"CLI"}', "--run-id", "cli-run-42", "--json", "--events"],
      dir,
    );
    expect(run2.code, run2.stderr).toBe(0);
    const payload = JSON.parse(run2.stdout) as {
      runId: string;
      status: string;
      result: { greeting: string };
      model_calls: number;
      events: unknown[];
    };
    expect(payload.runId).toBe("cli-run-42");
    expect(payload.status).toBe("completed");
    expect(payload.result).toEqual({ greeting: "Hello, CLI!" });
    expect(payload.model_calls).toBe(0);
    expect(payload.events.length).toBeGreaterThanOrEqual(4);
    for (const ev of payload.events) {
      expect(RunEventSchema.parse(ev)).toEqual(ev);
    }

    // Resuming the completed run replays cleanly.
    const resumed = await captureCli(
      ["run", "flows/hello.mjs", "--input", '{"name":"CLI"}', "--run-id", "cli-run-42", "--json"],
      dir,
    );
    expect(resumed.code).toBe(0);
    expect((JSON.parse(resumed.stdout) as { resumed: boolean }).resumed).toBe(true);

    // `runs` lists both runs with status and model_calls.
    const listed = await captureCli(["runs"], dir);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain("cli-run-42");
    expect(listed.stdout).toContain("completed");
    expect(listed.stdout).toContain("model_calls=0");

    // `runs <id> --events` prints valid compact JSONL.
    const inspected = await captureCli(["runs", "cli-run-42", "--events"], dir);
    expect(inspected.code).toBe(0);
    const lines = inspected.stdout.trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const line of lines) {
      const ev = RunEventSchema.parse(JSON.parse(line));
      expect(ev.run_id).toBe("cli-run-42");
      expect(ev.model_calls).toBe(0);
    }
  }, 30_000); // several CLI subprocesses: under 1 s locally, 5.4 s once on a hosted runner (#220)

  it("run returns exit code 1 and records failed status when a flow throws", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "fail-flow.mjs"),
      `export default {
        id: "example.fail",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx) {
          return ctx.step("explode", () => {
            throw new Error("boom from step");
          });
        },
      };\n`,
      "utf8",
    );

    const res = await captureCli(["run", "fail-flow.mjs", "--run-id", "fail-1", "--json"], dir);
    expect(res.code).toBe(1);
    const data = JSON.parse(res.stdout) as { status: string; error: string; model_calls: number };
    expect(data.status).toBe("failed");
    expect(data.error).toContain("boom from step");
    expect(data.model_calls).toBe(0);

    const listed = await captureCli(["runs", "--json"], dir);
    expect(listed.code).toBe(0);
    const runs = JSON.parse(listed.stdout) as Array<{ runId: string; status: string }>;
    expect(runs).toEqual([expect.objectContaining({ runId: "fail-1", status: "failed" })]);
  });

  it("fix resolves a paused run only when told what a person found, then --retry finishes it (#222)", async () => {
    const dir = tempDir();
    // A step that must not repeat. The first attempt fails mid-step, so resuming it pauses: Ottie cannot know
    // whether the submission went through.
    writeFileSync(
      join(dir, "submit-flow.mjs"),
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
      export default {
        id: "example.submit",
        input: { safeParse: (v) => ({ success: true, data: v ?? {} }) },
        async run(ctx, input) {
          return ctx.step("submit", () => {
            const log = existsSync(${JSON.stringify(join(dir, "submitted.txt"))}) ? readFileSync(${JSON.stringify(join(dir, "submitted.txt"))}, "utf8") : "";
            if (!existsSync(${JSON.stringify(join(dir, "fixed.txt"))})) throw new Error("the portal changed");
            writeFileSync(${JSON.stringify(join(dir, "submitted.txt"))}, log + input.invoice + "\\n");
            return "submitted " + input.invoice;
          }, { retry: "never" });
        },
      };\n`,
      "utf8",
    );
    const flow = ["--flow", "submit-flow.mjs"];
    expect(
      (await captureCli(["run", "submit-flow.mjs", "--run-id", "p-1", "--input", '{"invoice":"INV-1"}'], dir)).code,
    ).toBe(1);
    writeFileSync(join(dir, "fixed.txt"), "", "utf8");
    const paused = await captureCli(["fix", "p-1", ...flow, "--retry"], dir);
    expect(paused.code).toBe(2);
    expect(paused.stdout).toContain("status: paused");

    const diagnosis = JSON.parse((await captureCli(["fix", "p-1", "--json"], dir)).stdout) as {
      pausedStep?: string;
      input?: unknown;
      hints: string[];
    };
    expect(diagnosis.pausedStep).toBe("submit");
    expect(diagnosis.input).toEqual({ invoice: "INV-1" });
    expect(diagnosis.hints.join(" ")).toContain("--confirm-not-done");

    const both = await captureCli(["fix", "p-1", "--confirm-not-done", "--confirm-done", '"x"'], dir);
    expect(both.code).toBe(1);
    const resolved = await captureCli(["fix", "p-1", ...flow, "--confirm-not-done", "--retry"], dir);
    expect(resolved.stdout).toContain('resolved: step "submit" may run again');
    expect(resolved.stdout).toContain("status: completed");
    expect(resolved.code).toBe(0);
    expect(readFileSync(join(dir, "submitted.txt"), "utf8")).toBe("INV-1\n");
    const again = await captureCli(["fix", "p-1", "--confirm-not-done"], dir);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("is completed, not paused");

    // It did happen: the result is recorded and the step does not run again.
    rmSync(join(dir, "fixed.txt"));
    expect(
      (await captureCli(["run", "submit-flow.mjs", "--run-id", "p-2", "--input", '{"invoice":"INV-2"}'], dir)).code,
    ).toBe(1);
    expect((await captureCli(["fix", "p-2", ...flow, "--retry"], dir)).code).toBe(2);
    const done = await captureCli(
      ["fix", "p-2", ...flow, "--confirm-done", '"submitted INV-2"', "--retry", "--json"],
      dir,
    );
    expect(JSON.parse(done.stdout)).toEqual({ runId: "p-2", status: "completed", result: "submitted INV-2" });
    expect(readFileSync(join(dir, "submitted.txt"), "utf8")).toBe("INV-1\n");
  });

  it("dev starts everything in one process with no external services and serves /health, POST /runs, GET /runs", async () => {
    const dir = tempDir();
    expect((await captureCli(["init"], dir)).code).toBe(0);

    const server = await startDevServer({ cwd: dir, port: 0 });
    try {
      const healthRes = await fetch(`${server.url}/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; mode: string; runs: number };
      expect(health).toMatchObject({ ok: true, mode: "dev", runs: 0 });

      const runRes = await fetch(`${server.url}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          flow: "flows/hello.mjs",
          input: { name: "DevServer" },
          runId: "dev-run-1",
        }),
      });
      expect(runRes.status).toBe(200);
      const runBody = (await runRes.json()) as {
        runId: string;
        outcome: { status: string; result: { greeting: string } };
        summary: { model_calls: number };
      };
      expect(runBody.runId).toBe("dev-run-1");
      expect(runBody.outcome).toMatchObject({ status: "completed", result: { greeting: "Hello, DevServer!" } });
      expect(runBody.summary.model_calls).toBe(0);

      const listRes = await fetch(`${server.url}/runs`);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { runs: Array<{ runId: string; status: string }> };
      expect(listBody.runs).toHaveLength(1);
      expect(listBody.runs[0]).toMatchObject({ runId: "dev-run-1", status: "completed" });

      const detailRes = await fetch(`${server.url}/runs/dev-run-1`);
      expect(detailRes.status).toBe(200);
      const detailBody = (await detailRes.json()) as {
        summary: { model_calls: number };
        events: unknown[];
      };
      expect(detailBody.summary.model_calls).toBe(0);
      expect(detailBody.events.length).toBeGreaterThanOrEqual(4);
    } finally {
      await server.close();
    }
  });

  it("compiled CLI binary works end to end as a subprocess (init -> test -> run -> runs)", () => {
    const dir = tempDir();
    const out1 = execFileSync(process.execPath, [cliBin, "init"], { cwd: dir, encoding: "utf8" });
    expect(out1).toContain("Initialized Ottie project");

    execFileSync(process.execPath, ["--test", "test/hello.test.mjs"], { cwd: dir, encoding: "utf8" });

    const out2 = execFileSync(
      process.execPath,
      [cliBin, "run", "flows/hello.mjs", "--run-id", "subproc-1", "--input", '{"name":"Subprocess"}'],
      { cwd: dir, encoding: "utf8" },
    );
    expect(out2).toContain("run_id: subproc-1");
    expect(out2).toContain("status: completed");
    expect(out2).toContain("model_calls: 0");

    const out3 = execFileSync(process.execPath, [cliBin, "runs"], { cwd: dir, encoding: "utf8" });
    expect(out3).toContain("subproc-1");
    expect(out3).toContain("completed");
  }, 30_000); // four Node subprocesses: ~0.5 s locally, 4.4-5 s on hosted runners (was the 5 s default)

  it("records project, environment and the cli trigger on runs, and filters runs on them (PH0-T23)", async () => {
    const root = tempDir();
    expect((await captureCli(["init", "acme-finance"], root)).code).toBe(0);
    const dir = join(root, "acme-finance");
    const run = async (env?: string) => {
      const res = await captureCli(
        ["run", "flows/hello.mjs", "--input", '{"name":"Id"}', "--json", ...(env ? ["--env", env] : [])],
        dir,
      );
      expect(res.code, res.stderr).toBe(0);
      return JSON.parse(res.stdout) as { runId: string; identity: Record<string, unknown> };
    };
    const dev = await run();
    const prod = await run("prod");
    expect(dev.identity).toMatchObject({
      project: "acme-finance",
      environment: "dev",
      flow: { id: expect.any(String), version: expect.any(String) },
      trigger: { kind: "cli" },
      worker: { host: expect.any(String) },
    });
    expect(prod.identity).toMatchObject({ environment: "prod", trigger: { kind: "cli" } });

    const listed = await captureCli(["runs", "--env", "prod", "--json"], dir);
    expect((JSON.parse(listed.stdout) as Array<{ runId: string }>).map((r) => r.runId)).toEqual([prod.runId]);
    const byProject = await captureCli(["runs", "--project", "acme-finance", "--status", "completed", "--json"], dir);
    expect((JSON.parse(byProject.stdout) as unknown[]).length).toBe(2);
    expect((await captureCli(["runs", "--project", "nobody", "--json"], dir)).stdout).toBe("[]");
    const table = await captureCli(["runs"], dir);
    expect(table.stdout).toContain("acme-finance/prod");
    const shown = await captureCli(["runs", prod.runId], dir);
    expect(shown.stdout).toContain("trigger: cli");

    const bad = await captureCli(["runs", "--status", "done"], dir);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("--status must be one of");
    // An environment name reports could not filter on is refused before anything runs.
    const invalid = await captureCli(["run", "flows/hello.mjs", "--env", "Prod EU"], dir);
    expect(invalid.code).not.toBe(0);
  });
  it("runs a flow that calls another with ctx.callFlow, and lists its child runs with --parent (PH1-T37)", async () => {
    const root = tempDir();
    expect((await captureCli(["init", "acme"], root)).code).toBe(0);
    const dir = join(root, "acme");
    writeFileSync(
      join(dir, "flows", "parent.mjs"),
      `const any = { safeParse: (v) => ({ success: true, data: v ?? {} }) };
      const child = { id: "child", input: any, run: (ctx, input) => ctx.step("double", () => input.n * 2) };
      export default {
        id: "parent",
        input: any,
        async run(ctx) {
          const a = await ctx.callFlow("first", child, { n: 2 });
          const b = await ctx.callFlow("second", child, { n: 5 });
          return a + b;
        },
      };\n`,
      "utf8",
    );
    const run = await captureCli(["run", "flows/parent.mjs", "--run-id", "p-1", "--json"], dir);
    expect(run.code, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ status: "completed", result: 14 });

    const children = await captureCli(["runs", "--parent", "p-1", "--json"], dir);
    const listed = JSON.parse(children.stdout) as Array<{ runId: string; identity: { trigger: unknown } }>;
    expect(listed.map((r) => r.runId)).toEqual(["p-1/first", "p-1/second"]);
    expect(listed[0]?.identity.trigger).toEqual({ kind: "flow", id: "p-1" });
    const shown = await captureCli(["runs", "p-1/first"], dir);
    expect(shown.stdout).toContain("trigger: flow (p-1)");
  });
  it("writes a trace bundle next to the journal with --trace (PH1-T09)", async () => {
    const root = tempDir();
    expect((await captureCli(["init", "traced"], root)).code).toBe(0);
    const dir = join(root, "traced");
    const res = await captureCli(
      ["run", "flows/hello.mjs", "--input", '{"name":"Trace"}', "--run-id", "t-1", "--trace", "--json"],
      dir,
    );
    expect(res.code, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout) as { trace: string };
    expect(out.trace).toBe(join(dir, ".ottie", "traces", "t-1"));
    const manifest = JSON.parse(readFileSync(join(out.trace, "manifest.json"), "utf8")) as {
      format: string;
      attempts: Array<{ status: string; steps: Array<{ name: string; location?: string }> }>;
    };
    expect(manifest.format).toBe("ottie-trace/1");
    expect(manifest.attempts[0]?.status).toBe("completed");
    expect(manifest.attempts[0]?.steps[0]?.location).toMatch(/^flows\/hello\.mjs:\d+:\d+$/);
    const plain = await captureCli(["run", "flows/hello.mjs", "--input", '{"name":"Trace"}', "--run-id", "t-2"], dir);
    expect(plain.stdout).not.toContain("trace:");
  });
  it("ottie trace prints the run's viewer page, and explains a run without a bundle (PH1-T10)", async () => {
    const root = tempDir();
    expect((await captureCli(["init", "viewer"], root)).code).toBe(0);
    const dir = join(root, "viewer");
    expect(
      (await captureCli(["run", "flows/hello.mjs", "--input", '{"name":"V"}', "--run-id", "v-1", "--trace"], dir)).code,
    ).toBe(0);
    const shown = await captureCli(["trace", "v-1"], dir);
    expect(shown.code, shown.stderr).toBe(0);
    const page = join(dir, ".ottie", "traces", "v-1", "index.html");
    expect(shown.stdout).toBe(`trace: ${page}`);
    expect(readFileSync(page, "utf8")).toContain('id="trace-data"');
    const missing = await captureCli(["trace", "nope"], dir);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("ottie run --trace");
  });
});
