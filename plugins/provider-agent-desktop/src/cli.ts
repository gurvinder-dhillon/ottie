import { execFile } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { arch } from "node:os";
import { dirname, join } from "node:path";

export interface AgentDesktopErrorEnvelope {
  readonly code: string;
  readonly message: string;
  readonly suggestion?: string;
  readonly recovery?: {
    readonly strategy?: string;
    readonly retryable?: boolean;
    readonly requires_fresh_snapshot?: boolean;
  };
  readonly details?: Readonly<Record<string, unknown>>;
  readonly disposition?: {
    readonly delivery?: string;
    readonly retry?: string;
  };
}

export interface AgentDesktopEnvelope<T = Record<string, unknown>> {
  readonly version?: string;
  readonly ok: boolean;
  readonly command?: string;
  readonly data?: T;
  readonly error?: AgentDesktopErrorEnvelope;
}

export interface AgentDesktopExecOptions {
  readonly timeoutMs?: number;
  readonly allowFail?: boolean;
  /** Written to the command's stdin (`--stdin`): typed secrets never go on the command line, where `ps` shows them. */
  readonly stdin?: string;
}

export interface AgentDesktopRunner {
  exec<T = Record<string, unknown>>(
    args: readonly string[],
    opts?: AgentDesktopExecOptions,
  ): Promise<AgentDesktopEnvelope<T>>;
  dispose(): Promise<void>;
  getActiveChildPids(): number[];
}

export interface CliRunnerOptions {
  readonly binaryPath?: string;
  readonly defaultTimeoutMs?: number;
  readonly session?: string;
  readonly headed?: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;

/**
 * Resolves the bundled `agent-desktop` executable without relying on npm postinstall shims.
 */
export function resolveAgentDesktopBinary(): string {
  const req = createRequire(import.meta.url);
  const pkgDir = dirname(req.resolve("agent-desktop/package.json"));
  if (process.platform === "win32") {
    return join(pkgDir, "bin", `agent-desktop-win32-${arch()}.exe`);
  }
  return join(pkgDir, "bin", "agent-desktop");
}

function killProcessBestEffort(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.killed || child.exitCode !== null) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    } catch {
      // Process already exited.
    }
  }, 500);
  timer.unref();
}

/**
 * Default CLI runner invoking the bundled `agent-desktop` binary and tracking
 * all active child processes so `dispose()` leaves zero orphans.
 */
export function createAgentDesktopCliRunner(opts: CliRunnerOptions = {}): AgentDesktopRunner {
  const binaryPath = opts.binaryPath ?? resolveAgentDesktopBinary();
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const activeChildren = new Set<ChildProcess>();

  return {
    exec<T = Record<string, unknown>>(
      args: readonly string[],
      execOpts: AgentDesktopExecOptions = {},
    ): Promise<AgentDesktopEnvelope<T>> {
      const fullArgs: string[] = [];
      if (opts.session) {
        fullArgs.push("--session", opts.session);
      }
      if (opts.headed) {
        fullArgs.push("--headed");
      }
      fullArgs.push(...args);

      const timeoutMs = execOpts.timeoutMs ?? defaultTimeoutMs;

      return new Promise<AgentDesktopEnvelope<T>>((resolve, reject) => {
        const child = execFile(
          binaryPath,
          fullArgs,
          {
            timeout: timeoutMs,
            maxBuffer: MAX_BUFFER_BYTES,
            env: opts.env ? { ...process.env, ...opts.env } : process.env,
          },
          (error, stdout, stderr) => {
            activeChildren.delete(child);
            const raw = String(stdout ?? "").trim();
            if (raw.length > 0) {
              try {
                const parsed = JSON.parse(raw) as AgentDesktopEnvelope<T>;
                if (!parsed.ok && !execOpts.allowFail) {
                  const code = parsed.error?.code ?? "ACTION_FAILED";
                  const msg = parsed.error?.message ?? "agent-desktop command failed";
                  reject(new Error(`${args[0] ?? "agent-desktop"} failed (${code}): ${msg}`));
                  return;
                }
                resolve(parsed);
                return;
              } catch {
                // Fall through to error handling below.
              }
            }

            if (error && (error as { killed?: boolean }).killed) {
              resolve({
                ok: false,
                ...(args[0] !== undefined ? { command: args[0] } : {}),
                error: {
                  code: "TIMEOUT",
                  message: `agent-desktop "${args[0] ?? ""}" timed out after ${timeoutMs}ms`,
                },
              });
              return;
            }

            const detail = stderr ? String(stderr).slice(0, 300) : String(error ?? "empty stdout");
            reject(new Error(`Non-JSON output from agent-desktop "${args[0] ?? ""}": ${detail}`));
          },
        );

        if (execOpts.stdin !== undefined) child.stdin?.end(execOpts.stdin);
        activeChildren.add(child);
      });
    },

    async dispose(): Promise<void> {
      for (const child of activeChildren) {
        killProcessBestEffort(child);
      }
      activeChildren.clear();
    },

    getActiveChildPids(): number[] {
      const pids: number[] = [];
      for (const child of activeChildren) {
        if (typeof child.pid === "number" && child.exitCode === null) {
          pids.push(child.pid);
        }
      }
      return pids;
    },
  };
}
