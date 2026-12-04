// SPDX-License-Identifier: Apache-2.0
// How each coding-agent CLI is run for one AI step: headless, with its tools off (or read-only where it cannot turn
// them off), no session saved, in an empty folder. Flags come from each CLI's own `--help` or documentation; the
// `verified` note says which, and the guide lists them.

export const AGENTS = [
  "claude-code",
  "codex",
  "gemini",
  "antigravity",
  "opencode",
  "pi",
  "copilot",
  "cursor",
  "custom",
] as const;
export type AgentName = (typeof AGENTS)[number];

export interface AgentCall {
  /** Everything the model gets: the task, the input and the JSON Schema of the answer. */
  readonly prompt: string;
  readonly schema: Record<string, unknown>;
  readonly model?: string;
  /** An empty folder the CLI runs in, which it may also write the schema and the answer to. */
  readonly workDir: string;
  /** Paths inside `workDir` for agents that read the schema from, or write the answer to, a file. */
  readonly schemaFile: string;
  readonly answerFile: string;
}

export interface AgentInvocation {
  readonly args: string[];
  /** Sent on stdin, then stdin is closed. */
  readonly stdin?: string;
  /** Files to write into `workDir` before running. */
  readonly files?: Readonly<Record<string, string>>;
}

export interface AgentOutput {
  /** The answer: an already-parsed object, or text that holds JSON. */
  readonly answer: unknown;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface AgentPreset {
  /** The executable, looked up on PATH unless `command` overrides it. */
  readonly command: string;
  /** How sure we are of these flags: `help` (read from the installed CLI's --help) or `docs` (from its docs only). */
  readonly verified: "help" | "docs" | "unverified";
  invoke(call: AgentCall): AgentInvocation;
  parse(stdout: string, readAnswerFile: () => string | undefined): AgentOutput;
}

const model = (flag: string, m: string | undefined) => (m ? [flag, m] : []);

/** One JSON value, or the last one of a JSON Lines stream. */
function jsonOf(stdout: string): unknown {
  const text = stdout.trim();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    const lines = text.split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
    return lines;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/** The text of every event in a JSON Lines stream that carries a message's text, in order. */
function streamText(events: unknown): string {
  if (!Array.isArray(events)) return "";
  const texts: string[] = [];
  const visit = (value: unknown, depth: number): void => {
    const r = record(value);
    if (!r || depth > 4) return;
    for (const key of ["text", "content", "result", "response", "message"]) {
      if (typeof r[key] === "string") {
        texts.push(r[key]);
        return;
      }
    }
    for (const v of Object.values(r)) {
      if (Array.isArray(v)) v.forEach((x) => visit(x, depth + 1));
      else visit(v, depth + 1);
    }
  };
  events.forEach((e) => visit(e, 0));
  return texts.join("\n");
}

export const PRESETS: Record<Exclude<AgentName, "custom">, AgentPreset> = {
  // claude --help (2.1.x): -p, --output-format json, --json-schema, --tools "" (no built-in tools), --strict-mcp-config
  // (no MCP servers), --no-session-persistence. The JSON result holds `structured_output` when a schema was given.
  "claude-code": {
    command: "claude",
    verified: "help",
    invoke: (c) => ({
      args: [
        "-p",
        "--output-format",
        "json",
        "--json-schema",
        JSON.stringify(c.schema),
        "--tools",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        ...model("--model", c.model),
      ],
      stdin: c.prompt,
    }),
    parse(stdout) {
      const r = record(jsonOf(stdout)) ?? {};
      if (r["is_error"] === true) throw new Error(`Claude Code reported an error: ${String(r["result"] ?? "")}`);
      const usage = record(r["usage"]) ?? {};
      const inputTokens = num(usage["input_tokens"]);
      const outputTokens = num(usage["output_tokens"]);
      return {
        answer: r["structured_output"] ?? r["result"],
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      };
    },
  },
  // Codex docs (codex exec): prompt on stdin with `-`, --sandbox read-only, --ephemeral (no session files),
  // --skip-git-repo-check, --output-schema <file>, -o <file> (the final message).
  codex: {
    command: "codex",
    verified: "docs",
    invoke: (c) => ({
      args: [
        "exec",
        "--sandbox",
        "read-only",
        "--ephemeral",
        "--skip-git-repo-check",
        "--output-schema",
        c.schemaFile,
        "-o",
        c.answerFile,
        ...model("-m", c.model),
        "-",
      ],
      stdin: c.prompt,
      files: { [c.schemaFile]: JSON.stringify(c.schema) },
    }),
    parse: (stdout, readAnswerFile) => ({ answer: readAnswerFile() ?? stdout }),
  },
  // Gemini CLI docs (headless): -p, --output-format json → { response, stats, error? }. --approval-mode default:
  // tools that need approval cannot run without a person.
  gemini: {
    command: "gemini",
    verified: "docs",
    invoke: (c) => ({
      args: ["--output-format", "json", "--approval-mode", "default", ...model("-m", c.model), "-p", c.prompt],
    }),
    parse(stdout) {
      const r = record(jsonOf(stdout)) ?? {};
      const error = record(r["error"]);
      if (error) throw new Error(`Gemini CLI reported an error: ${String(error["message"] ?? "")}`);
      return { answer: r["response"] };
    },
  },
  // agy --help (1.4.x): --print, --output-format json, --json-schema, --mode plan (no edits),
  // --disable-slash-commands.
  antigravity: {
    command: "agy",
    verified: "help",
    invoke: (c) => ({
      args: [
        "--output-format",
        "json",
        "--json-schema",
        JSON.stringify(c.schema),
        "--mode",
        "plan",
        "--disable-slash-commands",
        ...model("--model", c.model),
        "--print",
        c.prompt,
      ],
    }),
    parse(stdout) {
      const json = jsonOf(stdout);
      const r = record(json);
      const answer = r ? (r["structured_output"] ?? r["result"] ?? r["response"] ?? r["text"] ?? r) : streamText(json);
      return { answer };
    },
  },
  // opencode run --help (2.x): --format json (JSON Lines events), --agent plan (the built-in agent without edits).
  opencode: {
    command: "opencode",
    verified: "help",
    invoke: (c) => ({ args: ["run", "--format", "json", "--agent", "plan", ...model("--model", c.model), c.prompt] }),
    parse: (stdout) => ({ answer: streamText(jsonOf(stdout)) || stdout }),
  },
  // pi --help (1.5.x): -p, --no-tools, --no-session, and no extensions, skills, MCP, prompt templates or context files.
  pi: {
    command: "pi",
    verified: "help",
    invoke: (c) => ({
      args: [
        "-p",
        "--no-tools",
        "--no-session",
        "--no-extensions",
        "--no-skills",
        "--no-mcp",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-approve",
        ...model("--model", c.model),
        c.prompt,
      ],
    }),
    parse: (stdout) => ({ answer: stdout }),
  },
  // copilot --help (1.0.x): -p, -s (only the answer), --available-tools with nothing listed, no custom instructions,
  // no built-in MCP servers, --no-ask-user. Without --allow-all-tools nothing that needs approval runs.
  copilot: {
    command: "copilot",
    verified: "help",
    invoke: (c) => ({
      args: [
        "-s",
        "--no-custom-instructions",
        "--disable-builtin-mcps",
        "--no-ask-user",
        "--no-auto-update",
        "--available-tools",
        "",
        ...model("--model", c.model),
        "-p",
        c.prompt,
      ],
    }),
    parse: (stdout) => ({ answer: stdout }),
  },
  // Cursor's docs could not be read when this was written: these are its documented print-mode flags from earlier
  // releases (-p, --output-format json → { result }). Without --force it applies no file changes.
  cursor: {
    command: "cursor-agent",
    verified: "unverified",
    invoke: (c) => ({ args: ["-p", "--output-format", "json", ...model("--model", c.model), c.prompt] }),
    parse(stdout) {
      const r = record(jsonOf(stdout)) ?? {};
      if (r["is_error"] === true) throw new Error(`Cursor reported an error: ${String(r["result"] ?? "")}`);
      return { answer: r["result"] ?? stdout };
    },
  },
};

/**
 * The JSON value in an agent's answer: the value itself, a JSON string, or JSON inside prose or a ```json fence.
 * Throws when there is none.
 */
export function extractJson(answer: unknown): unknown {
  if (answer !== null && typeof answer === "object") return answer;
  const text = String(answer ?? "").trim();
  const candidates = [text];
  for (const m of text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)) if (m[1]) candidates.push(m[1].trim());
  const first = text.search(/[{[]/);
  if (first >= 0) candidates.push(balanced(text, first));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // try the next one
    }
  }
  throw new Error(`the agent's answer holds no JSON: ${text.slice(0, 200) || "(empty)"}`);
}

/** The bracketed JSON text starting at `start`, ignoring brackets inside strings. */
function balanced(text: string, start: number): string {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}
