import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmGenerateRequest } from "@taskwright/protocol";
import { createLocalRuntime, workflow, z } from "@taskwright/sdk";
import { PRESETS, agentPrompt, createLlmService, extractJson } from "./index.js";
import type { AgentName, LlmAgentCliOptions } from "./index.js";

// PH1-T17: each agent is a fake executable that records how it was called and answers in that agent's output format.
// No real agent runs, nothing is logged in to, nothing is spent.

const here = dirname(fileURLToPath(import.meta.url));
const ANSWER = { data: { number: "INV-7", total: 120.5 }, confidence: 0.9 };
const request: LlmGenerateRequest = {
  system: "You extract structured data.",
  prompt: "Invoice INV-7 for EUR 120.50",
  schema: { type: "object", properties: { data: { type: "object" }, confidence: { type: "number" } } },
};

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** What each fake agent prints: the agent's real output format, around ANSWER. */
const OUTPUT: Record<Exclude<AgentName, "custom">, string> = {
  "claude-code": JSON.stringify({
    type: "result",
    is_error: false,
    result: JSON.stringify(ANSWER),
    structured_output: ANSWER,
    usage: { input_tokens: 812, output_tokens: 41 },
  }),
  codex: "(final message also on stdout)",
  gemini: JSON.stringify({ response: "```json\n" + JSON.stringify(ANSWER) + "\n```", stats: {} }),
  antigravity: JSON.stringify({ result: JSON.stringify(ANSWER) }),
  opencode: [
    { type: "step_start" },
    { type: "text", part: { type: "text", text: JSON.stringify(ANSWER) } },
    { type: "step_finish" },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n"),
  pi: `Here is the answer:\n${JSON.stringify(ANSWER)}\n`,
  copilot: JSON.stringify(ANSWER),
  cursor: JSON.stringify({ type: "result", is_error: false, result: JSON.stringify(ANSWER) }),
};

interface Recorded {
  argv: string[];
  stdin: string;
  cwd: string;
  cwdFiles: string[];
}

/** A folder of fake agents on PATH. `mode` makes them fail, hang or print junk. */
function fakeAgents(mode: "ok" | "fail" | "hang" | "junk" | "error-json" = "ok") {
  const dir = mkdtempSync(join(tmpdir(), "tw-fake-agents-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "calls.jsonl");
  for (const [agent, preset] of Object.entries(PRESETS)) {
    const output = OUTPUT[agent as keyof typeof OUTPUT];
    const script = `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
let stdin = "";
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, stdin, cwd: process.cwd(), cwdFiles: fs.readdirSync(".") }) + "\\n");
  const mode = ${JSON.stringify(mode)};
  if (mode === "fail") { process.stderr.write("not logged in\\n"); process.exit(3); }
  if (mode === "hang") { setInterval(() => {}, 1000); return; }
  if (mode === "error-json") {
    process.stdout.write(JSON.stringify({ type: "result", is_error: true, result: "Failed to authenticate: run claude auth login" }));
    process.exit(1);
  }
  if (mode === "junk") { process.stdout.write("I cannot help with that."); return; }
  const o = argv.indexOf("-o");
  if (o >= 0) fs.writeFileSync(argv[o + 1], ${JSON.stringify(JSON.stringify(ANSWER))});
  process.stdout.write(${JSON.stringify(output)});
});
`;
    const path = join(dir, preset.command);
    writeFileSync(path, script);
    chmodSync(path, 0o755);
  }
  const env = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`, CI: "" };
  const calls = (): Recorded[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as Recorded)
      : [];
  return { dir, env, calls };
}

describe("@taskwright/llm-agent-cli (PH1-T17)", () => {
  it.each([
    [
      "claude-code",
      ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--no-session-persistence"],
    ],
    ["codex", ["exec", "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check", "-"]],
    ["gemini", ["--output-format", "json", "--approval-mode", "default", "-p"]],
    ["antigravity", ["--output-format", "json", "--mode", "plan", "--disable-slash-commands", "--print"]],
    ["opencode", ["run", "--format", "json", "--agent", "plan"]],
    ["pi", ["-p", "--no-tools", "--no-session", "--no-extensions", "--no-mcp", "--no-context-files"]],
    ["copilot", ["-s", "--no-custom-instructions", "--disable-builtin-mcps", "--no-ask-user", "-p"]],
    ["cursor", ["-p", "--output-format", "json"]],
  ] as [AgentName, string[]][])(
    "%s: runs headless with its tools off, in an empty folder, and returns the JSON answer",
    async (agent, safety) => {
      const fake = fakeAgents();
      const service = createLlmService({ options: { agent, model: "small-model" }, env: fake.env });
      const result = await service.generateObject(request);

      expect(result.object).toEqual(ANSWER);
      expect(result.model).toBe(`${agent}:small-model`);
      expect(result.costUsd).toBeUndefined(); // the agent's plan pays; no per-call price
      if (agent === "claude-code") expect(result.usage).toEqual({ inputTokens: 812, outputTokens: 41 });

      const [call] = fake.calls();
      expect(call).toBeDefined();
      const seen = call as Recorded;
      for (const flag of safety) expect(seen.argv).toContain(flag);
      expect(seen.argv.join(" ")).toContain("small-model");
      // The whole task reaches the agent: instructions, the input, and the schema, on stdin or as the prompt argument.
      const prompt = seen.stdin || seen.argv.join("\n");
      expect(prompt).toContain("Invoice INV-7 for EUR 120.50");
      expect(prompt).toContain('"confidence"');
      expect(prompt).toContain("Do not use any tools");
      // An empty temp folder (codex also gets its schema file there), removed after the call.
      expect(seen.cwd).toContain("tw-agent-");
      expect(seen.cwdFiles).toEqual(agent === "codex" ? ["schema.json"] : []);
      expect(existsSync(seen.cwd)).toBe(false);
    },
  );

  it("passes the schema to the agents that can enforce it", async () => {
    const fake = fakeAgents();
    for (const agent of ["claude-code", "antigravity"] as const) {
      await createLlmService({ options: { agent }, env: fake.env }).generateObject(request);
    }
    const [claude, agy] = fake.calls();
    for (const call of [claude, agy]) {
      const argv = (call as Recorded).argv;
      expect(JSON.parse(argv[argv.indexOf("--json-schema") + 1] as string)).toEqual(request.schema);
    }
  });

  it("never runs a prompt through a shell", async () => {
    const fake = fakeAgents();
    const marker = join(fake.dir, "pwned");
    const nasty = { ...request, prompt: `$(touch ${marker}); \`touch ${marker}\` && touch ${marker}` };
    await createLlmService({ options: { agent: "pi" }, env: fake.env }).generateObject(nasty);
    expect(existsSync(marker)).toBe(false);
    expect((fake.calls()[0] as Recorded).argv.at(-1)).toContain(`$(touch ${marker})`);
  });

  it("explains a missing agent, a failed call, an answer with no JSON, and a timeout", async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "tw-no-agents-"));
    cleanup.push(() => rmSync(emptyDir, { recursive: true, force: true }));
    const empty = { ...process.env, PATH: emptyDir, CI: "" };
    await expect(createLlmService({ options: { agent: "codex" }, env: empty }).generateObject(request)).rejects.toThrow(
      '"codex" is not installed or not on PATH',
    );
    const failing = fakeAgents("fail");
    await expect(
      createLlmService({ options: { agent: "pi" }, env: failing.env }).generateObject(request),
    ).rejects.toThrow('"pi" exited with 3: not logged in');
    // Claude Code exits 1 with the reason in its JSON on stdout, and nothing on stderr.
    const loggedOut = fakeAgents("error-json");
    await expect(
      createLlmService({ options: { agent: "claude-code" }, env: loggedOut.env }).generateObject(request),
    ).rejects.toThrow('"claude" exited with 1: Claude Code reported an error: Failed to authenticate');
    const junk = fakeAgents("junk");
    await expect(
      createLlmService({ options: { agent: "copilot" }, env: junk.env }).generateObject(request),
    ).rejects.toThrow("holds no JSON: I cannot help with that.");
    const hang = fakeAgents("hang");
    const started = Date.now();
    await expect(
      createLlmService({ options: { agent: "pi", timeoutMs: 500 }, env: hang.env }).generateObject(request),
    ).rejects.toThrow("gave no answer within 500 ms");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("refuses to run in CI unless allowed", async () => {
    const fake = fakeAgents();
    const ci = { ...fake.env, CI: "true" };
    await expect(createLlmService({ options: { agent: "pi" }, env: ci }).generateObject(request)).rejects.toThrow(
      "for local development and does not run in CI",
    );
    const allowed = await createLlmService({ options: { agent: "pi", allowInCI: true }, env: ci }).generateObject(
      request,
    );
    expect(allowed.object).toEqual(ANSWER);
  });

  it("runs any other agent with agent: custom", async () => {
    const fake = fakeAgents();
    const options: LlmAgentCliOptions = { agent: "custom", command: "copilot", args: ["--ask", "{prompt}"] };
    const result = await createLlmService({ options, env: fake.env }).generateObject(request);
    expect(result.object).toEqual(ANSWER);
    expect((fake.calls()[0] as Recorded).argv[0]).toBe("--ask");
    expect(() => createLlmService({ options: { agent: "custom" } })).toThrow("needs command and args");
  });

  it("finds the JSON in an answer: an object, a JSON string, a fenced block, or JSON inside prose", () => {
    expect(extractJson(ANSWER)).toBe(ANSWER);
    expect(extractJson(JSON.stringify(ANSWER))).toEqual(ANSWER);
    expect(extractJson('Sure:\n```json\n{"a": 1}\n```\nDone.')).toEqual({ a: 1 });
    expect(extractJson('The answer is {"a": "x}y", "b": [1, {"c": 2}]} as asked.')).toEqual({
      a: "x}y",
      b: [1, { c: 2 }],
    });
    expect(() => extractJson("")).toThrow("no JSON");
    expect(agentPrompt(request).indexOf("JSON Schema")).toBeLessThan(agentPrompt(request).indexOf("Input:"));
  });

  it("runs a flow's AI step through a configured agent, end to end", async () => {
    const fake = fakeAgents();
    const cwd = mkdtempSync(join(tmpdir(), "tw-agent-e2e-"));
    cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, "node_modules", "@taskwright"), { recursive: true });
    symlinkSync(join(here, ".."), join(cwd, "node_modules", "@taskwright", "llm-agent-cli"), "dir");
    writeFileSync(
      join(cwd, "taskwright.config.json"),
      JSON.stringify({
        plugins: [{ package: "@taskwright/llm-agent-cli", options: { agent: "claude-code", model: "haiku" } }],
      }),
    );
    const previous = { PATH: process.env.PATH, CI: process.env.CI };
    process.env.PATH = fake.env.PATH;
    delete process.env.CI;
    cleanup.push(() => {
      process.env.PATH = previous.PATH;
      if (previous.CI !== undefined) process.env.CI = previous.CI;
    });

    const runtime = await createLocalRuntime({ cwd });
    cleanup.push(() => runtime.dispose());
    const flow = workflow({
      id: "finance.read",
      input: z.object({ text: z.string() }),
      async run(ctx, input) {
        const r = await ctx.ai.extract("read", {
          input: input.text,
          schema: z.object({ number: z.string(), total: z.number() }),
        });
        return r.data.number;
      },
    });
    const outcome = await runtime.run(flow, { text: "Invoice INV-7" }, { runId: "agent-e2e" });
    expect(outcome).toMatchObject({ status: "completed", result: "INV-7" });
    const calls = (await runtime.events("agent-e2e")).filter((e) => e.type === "model.called");
    expect(calls.map((e) => [e.model, e.input_tokens])).toEqual([["claude-code:haiku", 812]]);
    expect(readdirSync(fake.dir)).toContain("calls.jsonl");
  });
});
