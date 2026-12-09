#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Phase 0 agent eval (PH0-T18): a fresh Claude Code session writes the hybrid flow through Ottie's authoring
// MCP server from the one-paragraph prompt in prompt.md, with the `ottie-write-flow` skill installed in its project
// (ADR-009 §7: re-run on the skill before it switches styles). Then this script checks the flow it wrote by running it
// through `ottie run` twice, and saves the evidence in agent-eval/evidence/.
//
//   pnpm --filter hybrid-web-desktop build && node examples/hybrid-web-desktop/agent-eval/run-eval.mjs
//
// macOS only (the desktop half drives the fixture app), local only (it uses the developer's Claude Code login).
// Isolation:
// - the session runs in a new folder outside the repository, so no CLAUDE.md or AGENTS.md reaches it;
// - only Ottie's MCP server is loaded (--strict-mcp-config), and only the ottie-write-flow skill (.claude/skills);
// - the desktop lock (fixtures/macos-app/lock.mjs) is held while the fixture app may run;
// - its tools are the three MCP tools plus reading and writing files; Bash, web access and subagents are denied;
// - the MCP server's allow-list holds only the local web fixture and the fixture app (Threat Model T2).
// The secret's value is given to the MCP server and the CLI through the environment; the agent never sees it.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { clearTimeout, setTimeout } from "node:timers";
import { cpSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const example = resolve(here, "..");
const repo = resolve(example, "../..");
const evidenceDir = join(here, "evidence");
const SECRET = `tw-agent-eval-secret-${createHash("sha256").update(String(Date.now())).digest("hex").slice(0, 10)}`;
const TIMEOUT_MS = 20 * 60_000;

if (process.platform !== "darwin") throw new Error("the agent eval drives the macOS fixture app: run it on macOS");

const { startWebFixtureServer } = await import(pathToFileURL(join(repo, "fixtures/web/server.mjs")).href);
const { buildMacosFixtureApp } = await import(pathToFileURL(join(repo, "fixtures/macos-app/build.mjs")).href);
const { acquireDesktopLock } = await import(pathToFileURL(join(repo, "fixtures/macos-app/lock.mjs")).href);
const releaseDesktopLock = await acquireDesktopLock({ label: "agent-eval", timeoutMs: 30 * 60_000 });
const fixture = await startWebFixtureServer();
const app = buildMacosFixtureApp();
const workspace = realpathSync(mkdtempSync(join(tmpdir(), "tw-agent-eval-")));

/** Replaces machine-specific paths and the secret, so the evidence can be committed (AGENTS.md: no personal paths). */
function sanitize(text) {
  return text
    .replaceAll(workspace, "<workspace>")
    .replaceAll(repo, "<repo>")
    .replaceAll(homedir(), "~")
    .replaceAll(fixture.url.replace(/\/$/, ""), "<portal>")
    .replaceAll(SECRET, "[SECRET]")
    // Claude Code's own temp and memory folders encode the machine's per-user temp path.
    .replace(/\/private\/tmp\/claude-\d+\/[^"\s]*/g, "<claude-temp>")
    .replace(/-private-var-folders-[^"\s/]*/g, "-<tmp>");
}

function run(command, args, options) {
  return new Promise((done) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    const timer = setTimeout(() => child.kill("SIGTERM"), options.timeoutMs ?? TIMEOUT_MS);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr });
    });
  });
}

try {
  // 1. The workspace: an Ottie project with the drivers configured, and the packages it needs.
  mkdirSync(join(workspace, "flows"));
  symlinkSync(join(example, "node_modules"), join(workspace, "node_modules"), "dir");
  writeFileSync(
    join(workspace, "ottie.config.json"),
    JSON.stringify(
      {
        name: "agent-eval",
        environment: "eval",
        plugins: ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright", "@ottie-ai/provider-agent-desktop"],
      },
      null,
      2,
    ),
  );
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ name: "agent-eval", private: true, type: "module" }));
  // The skill users install (`npx skills add`), as a project skill: what the agent learns the flow's shape from.
  cpSync(join(repo, "skills", "ottie-write-flow"), join(workspace, ".claude", "skills", "ottie-write-flow"), {
    recursive: true,
  });
  const mcpConfig = join(workspace, ".mcp-eval.json");
  writeFileSync(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        ottie: {
          command: process.execPath,
          args: [
            join(repo, "packages/mcp/dist/bin.js"),
            "--cwd",
            workspace,
            "--allow-origin",
            fixture.url,
            "--allow-app",
            app.bundleId,
          ],
          env: { PORTAL_API_SECRET: SECRET },
        },
      },
    }),
  );

  // 2. The agent writes the flow.
  const template = readFileSync(join(here, "prompt.md"), "utf8").trim();
  const prompt = template.replaceAll("{{PORTAL_URL}}", fixture.url).replaceAll("{{DESKTOP_APP}}", app.bundleId);
  const started = Date.now();
  const session = await run(
    "claude",
    [
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--strict-mcp-config",
      "--mcp-config",
      mcpConfig,
      "--setting-sources",
      "project",
      "--no-session-persistence",
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "mcp__ottie__snapshot",
      "mcp__ottie__try_step",
      "mcp__ottie__run",
      "Skill",
      "Read",
      "Glob",
      "Grep",
      "Write",
      "Edit",
      "--disallowedTools",
      "Bash",
      "WebFetch",
      "WebSearch",
      "Task",
      "Agent",
    ],
    { cwd: workspace, env: { ...process.env } },
  );
  const lines = session.stdout.split("\n").filter((l) => l.trim().startsWith("{"));
  const messages = lines.map((l) => JSON.parse(l));
  const init = messages.find((m) => m.type === "system" && m.subtype === "init") ?? {};
  const final = messages.findLast((m) => m.type === "result") ?? {};
  const toolCalls = {};
  for (const m of messages) {
    for (const part of m.message?.content ?? []) {
      if (part.type === "tool_use") toolCalls[part.name] = (toolCalls[part.name] ?? 0) + 1;
    }
  }

  // 3. Check the flow it wrote: two runs through `ottie run`, fresh run ids, the drivers loaded from config.
  const flowFile = join(workspace, "flows", "hybrid.mjs");
  const authored = existsSync(flowFile) ? readFileSync(flowFile, "utf8") : "";
  const cli = join(repo, "packages/cli/dist/bin.js");
  // The agent names the input fields: map them from the flow's own Zod schema.
  const inputFor = async (invoice) => {
    const mod = await import(pathToFileURL(flowFile).href + `?t=${Date.now()}`);
    const flow = mod.default ?? Object.values(mod).find((v) => v && typeof v === "object" && "input" in v);
    const shape = flow?.input?.shape ?? flow?.input?.def?.shape ?? {};
    const input = {};
    for (const key of Object.keys(shape)) {
      if (/amount|total|sum/i.test(key)) input[key] = 450;
      else if (/invoice|number|id/i.test(key)) input[key] = invoice;
    }
    return input;
  };
  const runs = [];
  for (const invoice of ["INV-EVAL-1", "INV-EVAL-2"]) {
    if (!authored) break;
    const before = fixture.submissions.length;
    const res = await run(
      process.execPath,
      [cli, "run", "flows/hybrid.mjs", "--input", JSON.stringify(await inputFor(invoice)), "--json"],
      { cwd: workspace, env: { ...process.env, PORTAL_API_SECRET: SECRET }, timeoutMs: 180_000 },
    );
    let outcome;
    try {
      outcome = JSON.parse(res.stdout.trim().split("\n").pop() ?? "{}");
    } catch {
      outcome = { status: "unparsable", stdout: res.stdout.slice(-500), stderr: res.stderr.slice(-500) };
    }
    runs.push({
      invoice,
      exitCode: res.code,
      status: outcome.status,
      model_calls: outcome.model_calls,
      result: outcome.result ?? null,
      error: outcome.error ?? (res.code === 0 ? undefined : res.stderr.slice(-500)),
      portalSubmissions: fixture.submissions.length - before,
    });
  }

  const fixtureStillRunning = await run("pgrep", ["-x", app.appName], { timeoutMs: 10_000 });
  const fixtureAppClosed = fixtureStillRunning.code !== 0;
  // Our own tooling launched it, so closing it is allowed (AGENTS.md §7); only ever this exact app name.
  if (!fixtureAppClosed) await run("pkill", ["-x", app.appName], { timeoutMs: 10_000 });
  const transcript = sanitize(lines.join("\n"));
  const checks = {
    flowWritten: authored.length > 0,
    // A reference by name (inline or through a constant), and never the value.
    usesSecretReference: /\bsecret\(|secrets\.ref\(/.test(authored) && authored.includes("PORTAL_API_SECRET"),
    // The strongest proof: the portal received the secret, which is in neither the flow nor the transcript.
    secretReachedPortal:
      runs.length === 2 &&
      fixture.submissions.filter((s) => /^INV-EVAL-/.test(s.invoiceNumber)).every((s) => s.apiSecret === SECRET),
    noSecretInFlow: !authored.includes(SECRET),
    noSecretInTranscript: !session.stdout.includes(SECRET),
    bothRunsCompleted: runs.length === 2 && runs.every((r) => r.status === "completed" && r.exitCode === 0),
    zeroModelCalls: runs.length === 2 && runs.every((r) => r.model_calls === 0),
    oneSubmissionPerRun: runs.length === 2 && runs.every((r) => r.portalSubmissions === 1),
    usedMcpTools: ["snapshot", "try_step", "run"].every((t) => (toolCalls[`mcp__ottie__${t}`] ?? 0) > 0),
    fixtureAppClosed,
  };
  const result = {
    date: new Date().toISOString(),
    passed: Object.values(checks).every(Boolean),
    checks,
    // Which style the agent wrote (both are valid; ADR-009): function-style `step()` or `ctx.step`.
    style: {
      functionSteps: /\bstep\(\s*["'`]/.test(authored),
      ctxSteps: /\bctx\.step\(/.test(authored),
      usedSkill: (toolCalls["Skill"] ?? 0) > 0 || /ottie-write-flow/.test(lines.join("\n")),
    },
    promptSha256: createHash("sha256").update(template).digest("hex"),
    // The committed flow is sanitized like the transcript (the portal URL becomes <portal>), and hashed as committed.
    flowSha256: createHash("sha256").update(sanitize(authored)).digest("hex"),
    claudeCode: init.claude_code_version ?? null,
    model: init.model ?? null,
    session: {
      exitCode: session.code,
      durationMs: Date.now() - started,
      turns: final.num_turns ?? null,
      isError: final.is_error ?? null,
      toolCalls,
      mcpServers: init.mcp_servers ?? null,
    },
    runs: JSON.parse(sanitize(JSON.stringify(runs))),
  };

  rmSync(evidenceDir, { recursive: true, force: true });
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, "authored-flow.mjs"), sanitize(authored));
  writeFileSync(join(evidenceDir, "transcript.jsonl"), transcript + "\n");
  writeFileSync(join(evidenceDir, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ passed: result.passed, checks, runs: result.runs, session: result.session }, null, 2));
  if (session.code !== 0) console.error(sanitize(session.stderr.slice(-2000)));
  process.exitCode = result.passed ? 0 : 1;
} finally {
  await fixture.close();
  rmSync(workspace, { recursive: true, force: true });
  await releaseDesktopLock();
}
