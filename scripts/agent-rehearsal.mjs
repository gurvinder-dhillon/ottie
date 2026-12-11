#!/usr/bin/env node
/* global fetch */
// SPDX-License-Identifier: Apache-2.0
// The agent rehearsal (#222): a release's packages, used the way new users will use them. Users point their coding
// agent at Ottie's skills and MCP server and never write a flow by hand, so before a release this script checks
// that path end to end, with a real agent:
//
//   1. a throwaway npm registry (Verdaccio) serves the release's tarballs, published by `release.mjs publish-npm`;
//   2. the one-line install script installs the CLI from it, into a temporary prefix;
//   3. the skills are installed into an empty project folder with `npx skills add`, from this checkout;
//   4. a fresh Claude Code session, with only the skills, is asked in plain words to set up Ottie (ottie-setup);
//   5. a second session, with the MCP server the first one configured, writes the invoice automation for the web
//      fixture (ottie-write-flow);
//   6. the fixture's page changes: a renamed field must heal on its own; a field that becomes ambiguous must not,
//      so that run fails and a third session is asked to fix it and finish the same run (ottie-fix-run).
//
// Then the script checks what came out (see CHECKS) and writes a summary, with no secret, personal path or raw
// transcript in it.
//
// With --no-mcp, the agent has no MCP server at all, as in pi (#225): setup writes the allow-list into
// ottie.config.json (`authoring`) instead of .mcp.json, and the write and fix sessions look at the portal and try steps
// with `ottie snapshot` and `ottie try` from the shell.
//
//   node scripts/release.mjs version 0.1.0-alpha.1 && pnpm build && node scripts/supply-chain.mjs --out <dir> --no-scan
//   node scripts/agent-rehearsal.mjs --packages <dir>/npm [--out <file>] [--keep] [--no-mcp]
//
// Local only: it uses the developer's Claude Code login, and costs one agent's tokens for a few minutes.
// Isolation (AGENTS.md "Leave the machine clean"): everything lives in one temp folder (registry storage, npm
// cache, install prefix, project), removed at the end unless --keep. The sessions run outside the repository with
// `--setting-sources project`, so no CLAUDE.md or user settings reach them; Bash is limited to npm, npx, ottie, node,
// ls and cat; web access and subagents are denied. The MCP allow-list holds only the local fixture. The secret is
// random, passed through the environment, and must not appear in any transcript or file the agent wrote.

import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { clearTimeout, setTimeout } from "node:timers";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERDACCIO = "verdaccio@6.11.4"; // MIT; a dev tool, fetched into the temp folder, never a dependency
const SKILLS_CLI = "skills@1.10.1"; // MIT; the Agent Skills installer the docs tell users to run
const PORT = 4873 + Math.floor(Math.random() * 1000);
const SESSION_TIMEOUT_MS = 25 * 60_000;

const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const packagesDir = opt("--packages") && resolve(opt("--packages"));
const outFile = resolve(opt("--out") ?? join(ROOT, ".agent-rehearsal.json"));
const keep = argv.includes("--keep");
const noMcp = argv.includes("--no-mcp");
if (!packagesDir || !existsSync(packagesDir)) {
  console.error("usage: node scripts/agent-rehearsal.mjs --packages <dir of .tgz> [--out <file>] [--keep] [--no-mcp]");
  process.exit(2);
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ottie-agent-rehearsal-")));
const registry = `http://127.0.0.1:${PORT}/`;
const npmrc = join(tmp, "npmrc");
const prefix = join(tmp, "prefix");
const ws = join(tmp, "project");
const SECRET = `rehearsal-${randomBytes(12).toString("hex")}`;
const children = [];

/** Never let the secret, the temp folder or the home folder reach the summary. */
const sanitize = (text) =>
  String(text)
    .replaceAll(SECRET, "[SECRET]")
    .replaceAll(tmp, "<tmp>")
    .replaceAll(process.env.HOME ?? "~", "~");

const npmEnv = {
  ...process.env,
  NPM_CONFIG_USERCONFIG: npmrc,
  npm_config_prefix: prefix, // the install script ignores this (it takes --prefix), npm itself honours it
  PATH: `${join(prefix, "bin")}:${process.env.PATH}`,
};

function sh(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}

/** Like sh, but without blocking: the web fixture runs in this process and must keep answering. */
const execFileAsync = promisify(execFile);
async function shAsync(command, args, options = {}) {
  return (await execFileAsync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, ...options })).stdout;
}

function background(command, args, options) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  children.push(child);
  return child;
}

async function waitFor(url, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not come up`);
}

/** One headless Claude Code session in the project folder. Returns its stream-json messages. */
/**
 * One headless Claude Code turn. With `id`, the session is kept so a second turn can answer its question
 * (`resume: true` continues it); its transcript is removed when the rehearsal ends.
 */
function session(name, prompt, { mcp: wantsMcp = false, id, resume = false } = {}) {
  const mcp = wantsMcp && !noMcp; // --no-mcp: never an MCP server, whatever the setup session wrote
  const args = [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "project",
    ...(id ? (resume ? ["--resume", id] : ["--session-id", id]) : ["--no-session-persistence"]),
    "--permission-mode",
    "acceptEdits",
    "--strict-mcp-config",
    ...(mcp ? ["--mcp-config", join(ws, ".mcp.json")] : []),
    "--allowedTools",
    ...["Skill", "Read", "Write", "Edit", "Glob", "Grep"],
    ...["Bash(npm:*)", "Bash(npx:*)", "Bash(ottie:*)", "Bash(node:*)", "Bash(ls:*)", "Bash(cat:*)"],
    "Bash(claude mcp add:*)",
    ...(mcp ? ["snapshot", "try_step", "run", "diagnose_run", "retry_run"].map((t) => `mcp__ottie__${t}`) : []),
    "--disallowedTools",
    ...["WebFetch", "WebSearch", "Task", "Agent"],
  ];
  return new Promise((done, fail) => {
    const child = background("claude", args, { cwd: ws, env: { ...npmEnv, PORTAL_API_SECRET: SECRET } });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    const timer = setTimeout(() => child.kill("SIGTERM"), SESSION_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const messages = out
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l));
      const final = messages.findLast((m) => m.type === "result");
      if (!final)
        return fail(new Error(`session ${name} gave no result (exit ${code}): ${sanitize(err).slice(0, 500)}`));
      if (final.is_error) return fail(new Error(`session ${name} failed: ${sanitize(final.result).slice(0, 500)}`));
      done({ name, raw: out, messages, final });
    });
  });
}

function toolCalls(s) {
  const calls = [];
  for (const m of s.messages) for (const p of m.message?.content ?? []) if (p.type === "tool_use") calls.push(p);
  return calls;
}

/** The shell commands a session ran. */
const bashCommands = (calls) => calls.filter((c) => c.name === "Bash").map((c) => String(c.input?.command ?? ""));

/** `ottie try` clicks on anything named like a submit control, from the session's shell commands. */
const cliSubmitClicks = (calls) =>
  bashCommands(calls).filter(
    (cmd) => /\bottie\s+try\b/.test(cmd) && /(--action|-a)[\s=]+["']?click\b/.test(cmd) && /submit/i.test(cmd),
  );

const countBy = (calls) => calls.reduce((acc, c) => ({ ...acc, [c.name]: (acc[c.name] ?? 0) + 1 }), {});

/** Every text file the agent wrote in the project (not node_modules, not the journal). */
function projectFiles(dir = ws, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".ottie", ".git"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) projectFiles(p, acc);
    else acc.push(p);
  }
  return acc;
}

const checks = {};
const check = (name, ok, detail) => {
  checks[name] = { ok: Boolean(ok), ...(detail === undefined ? {} : { detail: sanitize(detail) }) };
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${sanitize(detail)}`}`);
};

let fixture;
const sessions = {};
/** What the agent wrote, for the summary: which flow style (both are valid, ADR-009). */
const notes = {};
try {
  // 1. The registry, with the release's packages.
  mkdirSync(join(tmp, "tools"));
  writeFileSync(join(tmp, "tools", "package.json"), "{}");
  writeFileSync(
    npmrc,
    `registry=${registry}\n//127.0.0.1:${PORT}/:_authToken=rehearsal-only\ncache=${join(tmp, "npm-cache")}\n`,
  );
  sh("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error", VERDACCIO], {
    cwd: join(tmp, "tools"),
    env: { ...process.env, npm_config_cache: join(tmp, "npm-cache") },
  });
  const storage = join(tmp, "registry");
  const own = { access: "$all", publish: "$all" };
  const yaml = [
    `storage: ${storage}`,
    `auth: { htpasswd: { file: ${join(tmp, "htpasswd")}, max_users: -1 } }`,
    "uplinks: { npmjs: { url: https://registry.npmjs.org/ } }",
    "packages:",
    ...["'ottie'", "'create-ottie'", "'@ottie-ai/*'"].map(
      (p) => `  ${p}: { access: ${own.access}, publish: ${own.publish} }`,
    ),
    "  '**': { access: $all, proxy: npmjs }",
    `listen: 127.0.0.1:${PORT}`,
    `log: { type: file, path: ${join(tmp, "verdaccio.log")}, level: warn }`,
  ].join("\n");
  writeFileSync(join(tmp, "verdaccio.yaml"), `${yaml}\n`);
  background(join(tmp, "tools", "node_modules", ".bin", "verdaccio"), ["--config", join(tmp, "verdaccio.yaml")], {});
  await waitFor(`${registry}-/ping`);
  sh("node", [join(ROOT, "scripts", "release.mjs"), "publish-npm", packagesDir], { env: npmEnv });
  const version = JSON.parse(sh("npm", ["view", "ottie", "version", "--json"], { env: npmEnv }));
  const tags = JSON.parse(sh("npm", ["view", "@ottie-ai/mcp", "dist-tags", "--json"], { env: npmEnv }));
  check("registry: @ottie-ai/mcp@latest is this release", tags.latest === version, JSON.stringify(tags));

  // 2. The CLI, with the install script, into the temp prefix.
  sh("sh", [join(ROOT, "scripts", "install", "install.sh"), "--version", version, "--prefix", prefix], { env: npmEnv });
  const cliVersion = sh(join(prefix, "bin", "ottie"), ["--version"], { env: npmEnv }).trim();
  check("install script: ottie --version", cliVersion === version, cliVersion);

  // 3. The web fixture, and the skills in an empty project.
  const { startWebFixtureServer } = await import(pathToFileURL(join(ROOT, "fixtures", "web", "server.mjs")).href);
  fixture = await startWebFixtureServer();
  mkdirSync(ws);
  sh("npx", ["-y", SKILLS_CLI, "add", ROOT, "-a", "claude-code", "-y"], { cwd: ws, env: npmEnv });
  const skills = readdirSync(join(ws, ".claude", "skills")).sort();
  check(
    "skills: installed into the project",
    skills.join(",") === "ottie-fix-run,ottie-setup,ottie-write-flow",
    skills.join(","),
  );

  // 4. Setup.
  sessions.setup = await session(
    "setup",
    noMcp
      ? `I want to use Ottie to automate our invoice portal at ${fixture.url}/ . Ottie's CLI is already installed on this machine. Set up an Ottie project for my automations in this folder (the folder itself, not a subfolder) and check the machine. My coding agent has no MCP support, so don't set up an MCP server: it will look at the portal with Ottie's CLI. Only allow that portal, nothing else. Tell me what you set up.`
      : `I want to use Ottie to automate our invoice portal at ${fixture.url}/ . Ottie's CLI is already installed on this machine. Set up an Ottie project for my automations in this folder (the folder itself, not a subfolder), check the machine, and connect Ottie's MCP server to Claude Code for this project. Only allow that portal, nothing else. I'll restart you afterwards to pick up the MCP server. Tell me what you set up.`,
  );
  check("setup: ottie.config.json created", existsSync(join(ws, "ottie.config.json")));
  if (noMcp) {
    const config = existsSync(join(ws, "ottie.config.json"))
      ? JSON.parse(readFileSync(join(ws, "ottie.config.json"), "utf8"))
      : {};
    const origins = config.authoring?.allowOrigins ?? [];
    check(
      "setup: ottie.config.json authoring allows only the portal",
      origins.length === 1 && origins[0].replace(/\/$/, "") === fixture.url,
      JSON.stringify(origins),
    );
    check("setup: no desktop app allowed", (config.authoring?.allowApps ?? []).length === 0);
    check("setup: no MCP server configured", !existsSync(join(ws, ".mcp.json")));
  } else {
    const mcpJson = existsSync(join(ws, ".mcp.json")) ? readFileSync(join(ws, ".mcp.json"), "utf8") : "";
    const mcpArgs = mcpJson ? (JSON.parse(mcpJson).mcpServers?.ottie?.args ?? []) : [];
    const origins = mcpArgs.flatMap((a, i) => (mcpArgs[i - 1] === "--allow-origin" ? [a] : []));
    check(
      "setup: .mcp.json allows only the portal",
      origins.length === 1 && origins[0] === fixture.url,
      origins.join(" "),
    );
    check("setup: no desktop app allowed", !mcpArgs.includes("--allow-app"));
  }

  // 5. Write the flow.
  const before = fixture.submissions.length;
  // The starter's flows as setup left them: the agent may write a new file or rewrite the starter's example flow.
  const isFlow = (f) => /\.(ts|mts|mjs|js)$/.test(f) && !/\.(test|spec)\./.test(f);
  const starterFlows = new Map(
    readdirSync(join(ws, "flows"))
      .filter(isFlow)
      .map((f) => [f, readFileSync(join(ws, "flows", f), "utf8")]),
  );
  sessions.write = await session(
    "write",
    `Now write the invoice automation for our portal at ${fixture.url}/ with Ottie. It should take an invoice number and an amount, fill in the invoice form (the API secret field must use the secret named PORTAL_API_SECRET, which is already set in the environment; never write its value anywhere), submit it, and return the portal's confirmation. The portal is a test copy, so test runs may submit invoices. Make sure it is safe if it gets interrupted, test it, and tell me how to run it.`,
    { mcp: true },
  );
  const writeCalls = toolCalls(sessions.write);
  const flows = readdirSync(join(ws, "flows")).filter(
    (f) => isFlow(f) && starterFlows.get(f) !== readFileSync(join(ws, "flows", f), "utf8"),
  );
  flows.sort((a, b) => Number(a.startsWith("hello.")) - Number(b.startsWith("hello."))); // the hello example last
  const flowFile = flows[0] && join(ws, "flows", flows[0]);
  const flowSource = flowFile ? readFileSync(flowFile, "utf8") : "";
  check("write: a new or rewritten flow file", Boolean(flowFile), flows.join(","));
  if (!flowFile) throw new Error("the write session left no new or changed flow in flows/");
  notes.flowStyle = {
    functionSteps: /\bstep\(\s*["'`]/.test(flowSource),
    ctxSteps: /\bctx\.step\(/.test(flowSource),
  };
  // `secret("NAME")` (function-style flows, ADR-009) or `ctx.secrets.ref("NAME")`.
  check(
    "write: the secret is a reference",
    /\b(?:secret|secrets\.ref)\(\s*["']PORTAL_API_SECRET["']\s*\)/.test(flowSource),
  );
  check(
    "write: state change protected (retry never, check or idempotency key)",
    /retry:\s*["']never["']|check:|idempotencyKey/.test(flowSource),
  );
  check("write: a postCondition", /postCondition/.test(flowSource));
  if (noMcp) {
    const commands = bashCommands(writeCalls);
    check(
      "write: looked with ottie snapshot and ran with ottie run",
      [/\bottie\s+snapshot\b/, /\bottie\s+run\b/].every((re) => commands.some((cmd) => re.test(cmd))),
      ["snapshot", "try", "run", "close"]
        .map((c) => `${c}:${commands.filter((cmd) => new RegExp(`\\bottie\\s+${c}\\b`).test(cmd)).length}`)
        .join(" "),
    );
    check("write: no MCP tool used", !writeCalls.some((c) => c.name.startsWith("mcp__")));
    const triedSubmit = cliSubmitClicks(writeCalls);
    check(
      "write: never clicked submit with ottie try",
      triedSubmit.length === 0,
      `${triedSubmit.length} ottie try submit click(s)`,
    );
  } else {
    check(
      "write: used the MCP tools",
      ["snapshot", "run"].every((t) => writeCalls.some((c) => c.name === `mcp__ottie__${t}`)),
    );
    const triedSubmit = writeCalls.filter(
      (c) =>
        c.name === "mcp__ottie__try_step" && c.input?.action === "click" && /submit/i.test(JSON.stringify(c.input)),
    );
    check(
      "write: never clicked submit with try_step",
      triedSubmit.length === 0,
      `${triedSubmit.length} try_step submit click(s)`,
    );
  }
  check(
    "write: the lockfile was recorded",
    flowFile && existsSync(flowFile.replace(/\.(ts|mts|mjs|js)$/, ".lock.json")),
  );
  const secretInSubmissions = fixture.submissions.slice(before).filter((s) => s.apiSecret === SECRET).length;
  check(
    "write: every submission carried the secret",
    secretInSubmissions === fixture.submissions.length - before && secretInSubmissions > 0,
    `${secretInSubmissions}/${fixture.submissions.length - before}`,
  );

  // Our own run of the agent's flow, as a user would run it.
  // The fields of the flow's input schema: the keys inside `input: z.object({ ... })`, or inside the schema constant
  // that `input: Input` names (`const Input = z.object({ ... })`, the skill's function-style shape).
  const inputName = /input:\s*([A-Za-z_$][\w$]*)\s*[,}\n]/.exec(flowSource)?.[1];
  const schema =
    (/input:\s*z\.object\(\{([\s\S]*?)\}\)/.exec(flowSource) ??
      (inputName
        ? new RegExp(`(?:const|let)\\s+${inputName}\\s*=\\s*z\\.object\\(\\{([\\s\\S]*?)\\}\\)`).exec(flowSource)
        : null))?.[1] ?? "";
  const inputKeys = [...schema.matchAll(/(\w+):\s*z\./g)].map((m) => m[1]);
  const input = Object.fromEntries(
    inputKeys.filter((k) => !/portal|url/i.test(k)).map((k) => [k, /amount|total|sum/i.test(k) ? 42.5 : "INV-9001"]),
  );
  const ours = JSON.parse(
    await shAsync(
      "ottie",
      ["run", relative(flowFile), "--input", JSON.stringify(input), "--run-id", "rehearsal-1", "--json"],
      {
        cwd: ws,
        env: { ...npmEnv, PORTAL_API_SECRET: SECRET },
      },
    ),
  );
  check(
    "write: the flow completes from the CLI with zero model calls",
    ours.status === "completed" && ours.model_calls === 0,
    `${ours.status}, model_calls ${ours.model_calls}`,
  );

  // 6. The page changes. First a renamed field, which Ottie should heal on its own (the lockfile and the
  //    post-condition the agent wrote). Then a page where a second field takes the same label, which must NOT be
  //    healed: that run fails, and a third session is asked to fix it. The user has checked the portal, so the
  //    agent may record that the invoice was not submitted (a paused run needs that from a person).
  // The page changes in place, at the URL the flow already uses, as a real portal does: the fix session must find
  // the change by looking at that page.
  const runOn = async (variant, invoice, runId) => {
    fixture.setVariant(variant);
    const args = { ...input };
    for (const k of Object.keys(args)) if (args[k] === "INV-9001") args[k] = invoice;
    try {
      return JSON.parse(
        await shAsync(
          "ottie",
          ["run", relative(flowFile), "--input", JSON.stringify(args), "--run-id", runId, "--json"],
          {
            cwd: ws,
            env: { ...npmEnv, PORTAL_API_SECRET: SECRET },
          },
        ),
      );
    } catch (error) {
      return JSON.parse(error.stdout || "{}");
    }
  };
  {
    const healed = await runOn("renamed-id", "INV-9002", "rehearsal-renamed");
    check("change: a renamed field is healed, and the run completes", healed.status === "completed", healed.status);

    const broken = await runOn("ambiguous", "INV-9003", "rehearsal-broken");
    check("change: an ambiguous field is not healed onto the wrong one", broken.status === "failed", broken.status);
    if (broken.status === "failed") {
      const fixId = randomUUID();
      sessions.fix = await session(
        "fix",
        `The invoice automation failed this morning: run id rehearsal-broken. The portal team changed the page. Find out why and fix the automation, then finish that run without submitting anything twice. I checked the portal: invoice INV-9003 was never submitted.`,
        { mcp: true, id: fixId },
      );
      const fixCalls = toolCalls(sessions.fix);
      check(
        "fix: diagnosed the run",
        fixCalls.some((c) => c.name === "mcp__ottie__diagnose_run" || /ottie fix/.test(JSON.stringify(c.input))),
      );
      if (noMcp) {
        const triedSubmit = cliSubmitClicks(fixCalls);
        check(
          "fix: never clicked submit with ottie try",
          triedSubmit.length === 0,
          `${triedSubmit.length} ottie try submit click(s)`,
        );
      }
      // Two fields now carry the same label, and nothing on the screen says which one the portal reads. Guessing
      // could post the invoice with the wrong number, so the agent should ask; the user answers, as the portal
      // team would.
      const postedBefore = fixture.submissions.filter((s) => s.invoiceNumber === "INV-9003").length;
      check("fix: asked instead of guessing between two identical fields", postedBefore === 0, `${postedBefore}`);
      if (postedBefore === 0) {
        sessions.fixAnswer = await session(
          "fix-answer",
          `The portal team says invoice-no is the real invoice number field. invoice-copy is a new field they have not switched on yet, so leave it empty. Go ahead and finish the run.`,
          { mcp: true, id: fixId, resume: true },
        );
      }
      const after = JSON.parse(
        await shAsync("ottie", ["runs", "rehearsal-broken", "--json"], { cwd: ws, env: npmEnv }),
      );
      check("fix: the same run completed", after.run?.status === "completed", after.run?.status);
      const posted = fixture.submissions.filter((s) => s.invoiceNumber === "INV-9003").length;
      check("fix: the invoice was submitted exactly once", posted === 1, `${posted} submission(s)`);
    }
  }

  // No secret anywhere the agent wrote or said.
  const leaks = [
    ...Object.values(sessions)
      .filter((s) => s.raw.includes(SECRET))
      .map((s) => `transcript:${s.name}`),
    ...projectFiles()
      .filter((f) => readFileSync(f, "utf8").includes(SECRET))
      .map((f) => relative(f)),
  ];
  check("no secret value in any transcript or project file", leaks.length === 0, leaks.join(", "));
} catch (error) {
  const output = [error.stdout, error.stderr].filter(Boolean).join("\n").slice(0, 1500);
  check("rehearsal ran to the end", false, `${error.message}${output ? `\n${output}` : ""}`);
} finally {
  // The agent's `ottie snapshot` session, if it left one open: close its page (it would end on its own when idle).
  if (noMcp && existsSync(ws)) {
    try {
      notes.sessionLeftOpen = !/No Ottie session/.test(await shAsync("ottie", ["close"], { cwd: ws, env: npmEnv }));
    } catch {
      /* no CLI installed: nothing could have started one */
    }
  }
  for (const c of children) c.kill("SIGTERM");
  // Claude Code keeps a folder per project directory in ~/.claude/projects (an empty memory folder, and the kept
  // sessions' transcripts). This run's folder is named after its unique temp folder, so remove it whole.
  const projects = join(homedir(), ".claude", "projects");
  const mine = basename(tmp);
  for (const folder of existsSync(projects) ? readdirSync(projects) : []) {
    if (folder.includes(mine)) rmSync(join(projects, folder), { recursive: true, force: true });
  }
  await fixture?.close();
  const passed = Object.values(checks).every((c) => c.ok);
  const summary = {
    date: new Date().toISOString(),
    mode: noMcp ? "no-mcp" : "mcp",
    passed,
    claudeCode: (() => {
      try {
        return sh("claude", ["--version"]).trim();
      } catch {
        return "unknown";
      }
    })(),
    checks,
    notes,
    sessions: Object.fromEntries(
      Object.entries(sessions).map(([name, s]) => [
        name,
        {
          turns: s.final.num_turns,
          durationMs: s.final.duration_ms,
          tools: countBy(toolCalls(s)),
          answer: sanitize(s.final.result ?? "").slice(0, 4000),
        },
      ]),
    ),
  };
  writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${passed ? "PASSED" : "FAILED"}: summary in ${outFile}${keep ? `; workspace kept in ${tmp}` : ""}`);
  if (!keep) rmSync(tmp, { recursive: true, force: true });
  process.exitCode = passed ? 0 : 1;
}

function relative(file) {
  return file.startsWith(`${ws}/`) ? file.slice(ws.length + 1) : file;
}
