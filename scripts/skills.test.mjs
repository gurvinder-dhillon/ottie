// SPDX-License-Identifier: Apache-2.0
// Ottie's agent skills (skills/) and the MCP configs they and the docs give (PH1-T20):
//   node --test scripts/skills.test.mjs     (after `pnpm build`)
//
// - every skill follows the Agent Skills spec (agentskills.io), so `npx skills add` and every agent can load it;
// - every relative link in a skill resolves;
// - the TypeScript flows in the skills typecheck against the SDK, and the Python ones parse;
// - every MCP config in the skill is on the docs page too, word for word;
// - every MCP config really starts Ottie's server, with its five tools and the allow-list it declares.
// - every `ottie` command and flag a skill shows is in the CLI (#225).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout, clearTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKILLS = join(ROOT, "skills");
const MCP_BIN = join(ROOT, "packages", "mcp", "dist", "bin.js");
const CLIENTS = join(SKILLS, "ottie-setup", "references", "mcp-clients.md");
const DOCS_PAGE = join(ROOT, "docs", "agents", "mcp.md");
const TOOLS = ["snapshot", "try_step", "run", "diagnose_run", "retry_run"];

const skillNames = readdirSync(SKILLS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

/** Every Markdown file of a skill, recursively. */
function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? markdownFiles(join(dir, d.name)) : d.name.endsWith(".md") ? [join(dir, d.name)] : [],
  );
}

/** The frontmatter of SKILL.md: top-level `key: value` lines, and the nested keys' names. */
function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "SKILL.md must start with YAML frontmatter between --- lines");
  const fields = {};
  for (const line of match[1].split("\n")) {
    const top = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (top) fields[top[1]] = top[2];
  }
  return { fields, body: text.slice(match[0].length) };
}

/** Fenced code blocks: `{ lang, code }`. */
function codeBlocks(text) {
  return [...text.matchAll(/```(\w*)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1], code: m[2] }));
}

test("there are skills, and each follows the Agent Skills spec", () => {
  assert.deepEqual(skillNames.sort(), ["ottie-fix-run", "ottie-setup", "ottie-write-flow"]);
  const allowed = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
  for (const name of skillNames) {
    const file = join(SKILLS, name, "SKILL.md");
    assert.ok(existsSync(file), `${name}/SKILL.md is missing`);
    const text = readFileSync(file, "utf8");
    const { fields, body } = frontmatter(text);
    for (const key of Object.keys(fields)) assert.ok(allowed.has(key), `${name}: unknown frontmatter field "${key}"`);
    // name: 1-64 characters, lowercase letters, digits and single hyphens, and the same as the folder.
    assert.equal(fields.name, name, `${name}: frontmatter name must match the folder`);
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64);
    // description: 1-1024 characters, and it says when to use the skill.
    assert.ok(fields.description && fields.description.length <= 1024, `${name}: description must be 1-1024 chars`);
    assert.match(fields.description, /\bUse when\b/, `${name}: the description must say when to use the skill`);
    if (fields.compatibility) assert.ok(fields.compatibility.length <= 500, `${name}: compatibility over 500 chars`);
    assert.ok(body.split("\n").length < 500, `${name}: keep SKILL.md under 500 lines; move detail to references/`);
  }
});

test("every relative link in a skill resolves", () => {
  for (const file of markdownFiles(SKILLS)) {
    for (const [, target] of readFileSync(file, "utf8").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(target) || target.startsWith("#")) continue;
      const path = resolve(dirname(file), target.split("#")[0]);
      assert.ok(existsSync(path), `${file.slice(ROOT.length + 1)} links to ${target}, which does not exist`);
    }
  }
});

test("the TypeScript flows in the skills typecheck against the SDK, and the Python flows parse", () => {
  const dir = mkdtempSync(join(tmpdir(), "tw-skills-ts-"));
  try {
    const files = [];
    let n = 0;
    for (const file of markdownFiles(SKILLS)) {
      for (const { lang, code } of codeBlocks(readFileSync(file, "utf8"))) {
        if (lang === "ts" && /export default workflow\(/.test(code)) {
          const source = code.includes('from "@ottie-ai/sdk"')
            ? code
            : `import { workflow, z } from "@ottie-ai/sdk";\n${code}`;
          const out = join(dir, `flow-${n++}.ts`);
          writeFileSync(out, source);
          files.push(out);
        }
        if (lang === "python") {
          execFileSync("python3", ["-I", "-c", "import ast,sys; ast.parse(sys.stdin.read())"], { input: code });
        }
      }
    }
    assert.ok(files.length >= 2, "expected the skills to contain complete TypeScript flows");
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023", "ESNext.Disposable"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
          types: [],
          paths: { "@ottie-ai/sdk": [join(ROOT, "packages", "sdk-ts", "dist", "index.d.ts")] },
        },
        files,
      }),
    );
    execFileSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", dir], {
      encoding: "utf8",
    });
  } catch (error) {
    assert.fail(`${error.message}\n${error.stdout ?? ""}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the TypeScript in the skills runs on Node.js 22: no `using` declarations", () => {
  for (const file of markdownFiles(SKILLS)) {
    for (const { lang, code } of codeBlocks(readFileSync(file, "utf8"))) {
      if (lang !== "ts") continue;
      assert.doesNotMatch(code, /^\s*(await\s+)?using\s+\w+\s*=/m, file.slice(ROOT.length + 1));
    }
  }
});

test("every ottie command and flag the skills show exists in the CLI (#225)", () => {
  const usage = new Map();
  const help = (command) => {
    if (!usage.has(command)) {
      usage.set(
        command,
        execFileSync(process.execPath, [join(ROOT, "packages", "cli", "dist", "bin.js"), command, "--help"], {
          encoding: "utf8",
        }),
      );
    }
    return usage.get(command);
  };
  let seen = 0;
  for (const file of markdownFiles(SKILLS)) {
    const text = readFileSync(file, "utf8");
    // Shell lines in fenced blocks, and inline `ottie …` code.
    const lines = [
      ...codeBlocks(text)
        .filter((b) => ["bash", "sh", ""].includes(b.lang))
        .flatMap((b) => b.code.split("\n")),
      ...[...text.matchAll(/`(ottie [^`]+)`/g)].map((m) => m[1]),
    ];
    for (const line of lines) {
      for (const m of line.matchAll(/(?:^|[\s;&|(])ottie\s+([a-z]+)([^#|;&]*)/g)) {
        const [, command, rest] = m;
        const usageText = help(command);
        assert.match(
          usageText,
          new RegExp(`ottie ${command}\\b`),
          `${file.slice(ROOT.length + 1)}: no "ottie ${command}"`,
        );
        for (const [flag] of rest.matchAll(/--[a-z][a-z-]*/g)) {
          assert.ok(
            new RegExp(`${flag}(?![a-z-])`).test(usageText),
            `${file.slice(ROOT.length + 1)}: "ottie ${command}" has no ${flag}`,
          );
        }
        seen++;
      }
    }
  }
  assert.ok(seen >= 10, `expected ottie commands in the skills, found ${seen}`);
});

/** The MCP configs in the skill's reference: `{ title, lang, code }`, one per fenced block. */
function clientConfigs() {
  const text = readFileSync(CLIENTS, "utf8");
  const configs = [];
  for (const section of text.split(/^## /m).slice(1)) {
    const title = section.split("\n")[0].trim();
    for (const block of codeBlocks(section)) configs.push({ title, ...block });
  }
  return configs;
}

test("every MCP config in the skill is on the docs page, word for word", () => {
  const page = readFileSync(DOCS_PAGE, "utf8");
  const configs = clientConfigs();
  assert.ok(configs.length >= 9);
  for (const { title, code } of configs) {
    assert.ok(page.includes(code.trim()), `docs/agents/mcp.md is missing the ${title} config:\n${code}`);
  }
});

/** The command line a config starts, as an argv array. */
function argvOf({ lang, code }) {
  if (lang === "bash") {
    const after = code.trim().split(" -- ")[1];
    return after.split(/\s+/);
  }
  if (lang === "toml") {
    const command = /^command = "(.*)"$/m.exec(code)[1];
    return [command, ...JSON.parse(/^args = (\[.*\])$/m.exec(code)[1])];
  }
  const server = Object.values(JSON.parse(code).mcpServers ?? JSON.parse(code).servers ?? JSON.parse(code).mcp)[0];
  return Array.isArray(server.command) ? server.command : [server.command, ...server.args];
}

/** Starts the server the way an agent does, and talks MCP to it over stdio (JSON-RPC, one message per line). */
async function talkTo(argv, cwd) {
  const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  const waiting = new Map();
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  let id = 0;
  const request = (method, params) =>
    new Promise((resolveReply, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}; stderr:\n${stderr}`)), 15_000);
      waiting.set(++id, (message) => (clearTimeout(timer), resolveReply(message)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "ottie-skills-test", version: "0.0.0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return {
    request,
    close: () =>
      new Promise((done) => {
        child.once("exit", done);
        child.stdin.end();
        setTimeout(() => child.kill(), 2_000).unref();
      }),
  };
}

test("every MCP config starts Ottie's server, with its five tools and the allow-list it declares", async () => {
  const project = mkdtempSync(join(tmpdir(), "tw-skills-mcp-"));
  try {
    for (const config of clientConfigs()) {
      let argv = argvOf(config);
      // `npx -y @ottie-ai/mcp@latest` is this checkout's build; the placeholders are a real project folder.
      assert.deepEqual(argv.slice(0, 3), ["npx", "-y", "@ottie-ai/mcp@latest"], `${config.title}: unexpected command`);
      argv = [process.execPath, MCP_BIN, ...argv.slice(3)].map((a) =>
        a === "/path/to/project" || a === "${workspaceFolder}" ? project : a,
      );
      assert.ok(argv.includes("--allow-origin"), `${config.title}: the example must show the allow-list`);
      const server = await talkTo(argv, project);
      try {
        const listed = await server.request("tools/list", {});
        assert.deepEqual(
          listed.result.tools.map((t) => t.name),
          TOOLS,
          `${config.title}: the server did not list Ottie's tools`,
        );
        // The allow-list is in force: an origin the config did not allow is refused before anything opens.
        const denied = await server.request("tools/call", {
          name: "snapshot",
          arguments: { url: "https://not-allowed.example/" },
        });
        assert.equal(denied.result.isError, true, config.title);
        assert.match(JSON.stringify(denied.result), /not in the MCP session allow-list/);
      } finally {
        await server.close();
      }
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
