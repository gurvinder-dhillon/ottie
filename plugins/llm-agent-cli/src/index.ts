// SPDX-License-Identifier: Apache-2.0
// `@taskwright/llm-agent-cli` (PH1-T17): the `llm` service on a coding-agent CLI you are already logged in to, so AI
// steps can be tried on a laptop without an API key. For local development only: these CLIs are slow to start,
// rate-limited, need a person logged in, and their plans are meant for personal, interactive use. It refuses to run in
// CI unless told otherwise. Production runs use `@taskwright/llm-ai-sdk`.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LLM_CONTRACT_VERSION, LLM_SERVICE, definePlugin, defineService, z } from "@taskwright/protocol";
import type {
  DefinedPlugin,
  LlmGenerateRequest,
  LlmGenerateResult,
  LlmService,
  PluginFactoryContext,
} from "@taskwright/protocol";
import { AGENTS, PRESETS, extractJson } from "./agents.js";
import type { AgentCall, AgentInvocation, AgentName, AgentPreset } from "./agents.js";

export { AGENTS, PRESETS, extractJson };
export type { AgentName, AgentPreset };

export const LlmAgentCliOptionsSchema = z
  .object({
    agent: z.enum(AGENTS),
    /** The agent's model, in its own naming (e.g. `sonnet`, `gpt-5-mini`, `anthropic/claude-haiku-5-5`). */
    model: z.string().min(1).optional(),
    /** The executable, when it is not on PATH under its usual name. */
    command: z.string().min(1).optional(),
    /**
     * `custom`: the arguments; `{prompt}` is replaced by the prompt, otherwise the prompt goes on stdin. The answer is
     * read from stdout.
     */
    args: z.array(z.string()).optional(),
    /** Give up on one call after this long (default 300 000 ms; agents are slow to start). */
    timeoutMs: z.number().int().positive().optional(),
    /** Run even when `CI` is set. These plans are for personal use: check your agent's terms first. */
    allowInCI: z.boolean().optional(),
  })
  .superRefine((o, ctx) => {
    if (o.agent === "custom" && (!o.command || !o.args)) {
      ctx.addIssue({ code: "custom", path: ["command"], message: 'agent "custom" needs command and args' });
    }
  });
export type LlmAgentCliOptions = z.input<typeof LlmAgentCliOptionsSchema>;

export interface LlmAgentCliServiceOptions {
  readonly options: LlmAgentCliOptions;
  /** The environment the agent runs with (default `process.env`); tests also use it to set `PATH`. */
  readonly env?: NodeJS.ProcessEnv;
}

/** The agent ran but failed, timed out or could not be started. */
export class AgentCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentCliError";
  }
}

/** What the agent is asked: one prompt holding the task, the input and the schema, so every agent gets the same. */
export function agentPrompt(request: LlmGenerateRequest): string {
  return [
    request.system ?? "",
    "Do not use any tools, and do not read or change any files. Work only from the input below.",
    "Answer with only a JSON value that matches this JSON Schema, with no other text:",
    JSON.stringify(request.schema),
    "Input:",
    request.prompt,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const customPreset = (o: z.output<typeof LlmAgentCliOptionsSchema>): AgentPreset => ({
  command: o.command as string,
  verified: "unverified",
  invoke(c): AgentInvocation {
    const args = (o.args ?? []).map((a) => a.replaceAll("{prompt}", c.prompt));
    const inline = (o.args ?? []).some((a) => a.includes("{prompt}"));
    return inline ? { args } : { args, stdin: c.prompt };
  },
  parse: (stdout) => ({ answer: stdout }),
});

function run(
  command: string,
  invocation: AgentInvocation,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // No shell: arguments are passed as they are, so nothing in a prompt is ever run as a command.
    const child = spawn(command, invocation.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid as number), "SIGKILL"); // the agent and anything it started
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new AgentCliError(
          error.code === "ENOENT"
            ? `"${command}" is not installed or not on PATH; install the agent and log in, or set "command"`
            : `"${command}" could not start: ${error.message}`,
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new AgentCliError(`"${command}" gave no answer within ${timeoutMs} ms`));
      else resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => undefined); // an agent that never reads stdin
    child.stdin.end(invocation.stdin ?? "");
  });
}

/** The `llm` service, without the plugin wrapper. */
export function createLlmService(s: LlmAgentCliServiceOptions): LlmService {
  const o = LlmAgentCliOptionsSchema.parse(s.options);
  const env = s.env ?? process.env;
  const preset = o.agent === "custom" ? customPreset(o) : PRESETS[o.agent];
  const command = o.command ?? preset.command;

  return {
    async generateObject(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
      if (env["CI"] && env["CI"] !== "false" && !o.allowInCI) {
        throw new AgentCliError(
          `@taskwright/llm-agent-cli is for local development and does not run in CI (CI is set). ` +
            `Use @taskwright/llm-ai-sdk with an API key, or set "allowInCI": true if your agent's terms allow it.`,
        );
      }
      const modelId = request.model ?? o.model;
      // A new, empty folder per call: the agent sees no project, and nothing it writes outlives the call.
      const workDir = mkdtempSync(join(tmpdir(), "tw-agent-"));
      try {
        const call: AgentCall = {
          prompt: agentPrompt(request),
          schema: request.schema,
          ...(modelId ? { model: modelId } : {}),
          workDir,
          schemaFile: join(workDir, "schema.json"),
          answerFile: join(workDir, "answer.txt"),
        };
        const invocation = preset.invoke(call);
        for (const [path, content] of Object.entries(invocation.files ?? {})) writeFileSync(path, content);
        const { code, stdout, stderr } = await run(command, invocation, workDir, env, o.timeoutMs ?? 300_000);
        const readAnswerFile = () => {
          try {
            return readFileSync(call.answerFile, "utf8");
          } catch {
            return undefined;
          }
        };
        if (code !== 0) {
          // Some agents (Claude Code, Cursor) report why they failed in their JSON on stdout, not on stderr.
          try {
            preset.parse(stdout, readAnswerFile);
          } catch (error) {
            throw new AgentCliError(`"${command}" exited with ${code}: ${(error as Error).message}`);
          }
          const why = (stderr.trim() || stdout.trim()).split("\n").slice(-5).join(" ");
          throw new AgentCliError(`"${command}" exited with ${code}: ${why || "no message"}`);
        }
        const output = preset.parse(stdout, readAnswerFile);
        return {
          object: extractJson(output.answer),
          model: `${o.agent}:${modelId ?? "default"}`,
          usage: {
            ...(output.inputTokens !== undefined ? { inputTokens: output.inputTokens } : {}),
            ...(output.outputTokens !== undefined ? { outputTokens: output.outputTokens } : {}),
          },
          // No cost: the agent's plan pays, not a per-call price.
        };
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  };
}

/** The plugin, as listed in `taskwright.config.json`: `{ "package": "@taskwright/llm-agent-cli", "options": {…} }`. */
export function createPlugin(context: PluginFactoryContext<LlmAgentCliOptions>): DefinedPlugin {
  const service = createLlmService({ options: context.options });
  return definePlugin({
    id: "llm-agent-cli",
    version: "0.0.0",
    provides: {
      services: [
        defineService(LLM_SERVICE, LLM_CONTRACT_VERSION, {
          generateObject: (request: LlmGenerateRequest) => service.generateObject(request),
        }),
      ],
    },
  });
}
