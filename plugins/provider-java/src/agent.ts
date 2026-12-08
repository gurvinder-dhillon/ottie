// SPDX-License-Identifier: Apache-2.0
// Launching a Java app with the Ottie agent, and talking to the agent (protocol 1, ADR-006 §12, threat model T9).
//
// Ottie listens on 127.0.0.1 on a random port before it starts the app. The agent connects out, presents the
// one-time token (passed in the environment, never on the command line) and then answers newline-delimited JSON.
// The app never listens on a socket. Nothing the agent sends is logged.

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { basename, dirname, extname, join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

/** The agent protocol versions this driver speaks. */
export const SUPPORTED_PROTOCOLS: readonly number[] = [1];

/**
 * The agent jar shipped in this package, in `dist/` next to the compiled driver (built in CI with a JDK; see
 * scripts/build-agent.mjs). When the driver runs from its TypeScript source (tests), the jar is still in `dist/`.
 */
export function defaultAgentJar(moduleUrl: string = import.meta.url): string {
  const here = dirname(fileURLToPath(moduleUrl));
  return join(basename(here) === "src" ? join(dirname(here), "dist") : here, "ottie-java-agent.jar");
}

/** How to start a Java app. */
export interface JavaLaunchSpec {
  /**
   * The app: a `.jar` (run with `java -jar`), or a native launcher such as a jpackage executable (the agent is
   * loaded through `JAVA_TOOL_OPTIONS`). Ignored when `mainClass` is set.
   */
  readonly app: string;
  /** Run this main class from `classPath` instead of a jar. */
  readonly mainClass?: string;
  /** Class path entries for `mainClass`. */
  readonly classPath?: readonly string[];
  /** The Java runtime to use (default: `JAVA_HOME`, else `java` on the `PATH`). Not used for native launchers. */
  readonly javaHome?: string;
  /** Extra JVM options, before the main class or jar. Not used for native launchers. */
  readonly jvmArgs?: readonly string[];
  /** Arguments for the app. */
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  /** How long to wait for the agent's hello (default 30 s). */
  readonly timeoutMs?: number;
  /** The agent jar (default: the one shipped in this package). */
  readonly agentJar?: string;
}

export interface AgentHello {
  readonly protocol: number;
  readonly agent: string;
  readonly pid: string | null;
  readonly java: {
    readonly version?: string;
    readonly vendor?: string;
    readonly vm?: string;
    readonly arch?: string;
    readonly os?: string;
  };
}

/** An error the agent reported, with its stable code (`STALE_REF`, `NO_WINDOW`, `TIMEOUT`, …). */
export class AgentCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentCallError";
  }
}

/** The app could not load the agent. `fix` says what the user can do about it. */
export class JavaAgentLaunchError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
  ) {
    super(fix ? `${message} ${fix}` : message);
    this.name = "JavaAgentLaunchError";
  }
}

/** A launched app and its connected agent. */
export interface AgentSession {
  readonly hello: AgentHello;
  readonly pid: number | undefined;
  call<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  alive(): boolean;
  /** Ends the app: the connection is closed, then the process is killed. Idempotent. */
  close(force?: boolean): Promise<void>;
}

const OUTPUT_LIMIT = 16 * 1024;

/** Builds the command for a launch spec. Exported for tests. */
export function launchCommand(
  spec: JavaLaunchSpec,
  agentArg: string,
): { command: string; args: string[]; toolOptions?: string } {
  const java = (home?: string) => {
    const exe = process.platform === "win32" ? "java.exe" : "java";
    const base = home ?? process.env["JAVA_HOME"];
    return base ? join(base, "bin", exe) : "java";
  };
  if (spec.mainClass) {
    return {
      command: java(spec.javaHome),
      args: [
        agentArg,
        ...(spec.jvmArgs ?? []),
        "-cp",
        (spec.classPath ?? []).join(process.platform === "win32" ? ";" : ":"),
        spec.mainClass,
        ...(spec.args ?? []),
      ],
    };
  }
  if (extname(spec.app).toLowerCase() === ".jar") {
    return {
      command: java(spec.javaHome),
      args: [agentArg, ...(spec.jvmArgs ?? []), "-jar", spec.app, ...(spec.args ?? [])],
    };
  }
  return { command: spec.app, args: [...(spec.args ?? [])], toolOptions: agentArg };
}

/** Starts the app with the agent and waits for the agent's hello. Kills the app if anything fails. */
export async function launchWithAgent(spec: JavaLaunchSpec): Promise<AgentSession> {
  const agentJar = spec.agentJar ?? defaultAgentJar();
  if (!existsSync(agentJar)) {
    throw new JavaAgentLaunchError(
      `The Ottie Java agent is missing (${agentJar}).`,
      "Reinstall @ottie-ai/provider-java, or build it with a JDK: node plugins/provider-java/scripts/build-agent.mjs.",
    );
  }
  const token = randomBytes(24).toString("hex");
  const timeoutMs = spec.timeoutMs ?? 30_000;

  let socket: Socket | undefined;
  let child: ChildProcess | undefined;
  let output = "";
  let exited = false;
  let exitCode: number | null = null;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  let nextId = 1;
  let onHello: ((hello: AgentHello) => void) | undefined;
  let onFail: ((e: Error) => void) | undefined;
  const helloPromise = new Promise<AgentHello>((resolve, reject) => {
    onHello = resolve;
    onFail = reject;
  });

  const server: Server = createServer((s) => {
    let buffer = "";
    let authed = false;
    s.setEncoding("utf8");
    s.on("error", () => {});
    s.on("close", () => {
      if (s !== socket) return;
      for (const p of pending.values()) p.reject(new AgentCallError("NO_WINDOW", "the app closed its connection"));
      pending.clear();
    });
    s.on("data", (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          s.destroy();
          return;
        }
        if (!authed) {
          const presented = Buffer.from(typeof msg["token"] === "string" ? msg["token"] : "");
          const expected = Buffer.from(token);
          if (
            msg["type"] !== "hello" ||
            presented.length !== expected.length ||
            !timingSafeEqual(presented, expected) ||
            socket !== undefined
          ) {
            s.destroy(); // a wrong token, or a second connection: refused
            return;
          }
          authed = true;
          socket = s;
          const { token: _drop, type: _type, ...hello } = msg;
          void _drop;
          void _type;
          onHello?.(hello as unknown as AgentHello);
          continue;
        }
        const p = pending.get(msg["id"] as number);
        if (!p) continue;
        pending.delete(msg["id"] as number);
        const error = msg["error"] as { code?: string; message?: string } | undefined;
        if (error) p.reject(new AgentCallError(error.code ?? "INTERNAL", error.message ?? "agent error"));
        else p.resolve(msg["result"]);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const agentArg = `-javaagent:${agentJar}=connect=127.0.0.1:${port}`;
  const { command, args, toolOptions } = launchCommand(spec, agentArg);
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...(spec.env ?? {}) };
  env["OTTIE_JAVA_AGENT_TOKEN"] = token;
  if (toolOptions) {
    const existing = env["JAVA_TOOL_OPTIONS"];
    env["JAVA_TOOL_OPTIONS"] = existing ? `${existing} ${toolOptions}` : toolOptions;
  }

  const close = async (force = true): Promise<void> => {
    socket?.destroy();
    server.close();
    if (child && !exited) {
      child.kill(force ? "SIGKILL" : "SIGTERM");
      await new Promise<void>((resolve) => {
        if (exited) return resolve();
        const timer = setTimeout(() => {
          child?.kill("SIGKILL");
          resolve();
        }, 3000);
        child?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  try {
    child = spawn(command, args, { cwd: spec.cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  } catch (error) {
    server.close();
    throw new JavaAgentLaunchError(`Could not start ${command}: ${(error as Error).message}`);
  }
  const keep = (d: Buffer) => {
    output = (output + d.toString("utf8")).slice(-OUTPUT_LIMIT); // kept only for a launch error message
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  child.on("error", (e) => onFail?.(new JavaAgentLaunchError(`Could not start ${command}: ${e.message}`)));
  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
    onFail?.(explainEarlyExit(code, output));
  });

  const timer = setTimeout(
    () =>
      onFail?.(new JavaAgentLaunchError(`The Java agent did not connect within ${timeoutMs} ms.`, agentAdvice(output))),
    timeoutMs,
  );
  let hello: AgentHello;
  try {
    hello = await helloPromise;
  } catch (error) {
    await close(true);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!SUPPORTED_PROTOCOLS.includes(hello.protocol)) {
    await close(true);
    throw new JavaAgentLaunchError(
      `The Java agent speaks protocol ${hello.protocol}; this driver supports ${SUPPORTED_PROTOCOLS.join(", ")}.`,
      "Use the agent shipped with this version of @ottie-ai/provider-java.",
    );
  }

  return {
    hello,
    pid: child.pid,
    alive: () => !exited,
    close,
    call<T>(method: string, params: Record<string, unknown> = {}, callTimeoutMs = 20_000): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (!socket || exited) {
          reject(
            new AgentCallError("NO_WINDOW", `the app has exited${exitCode === null ? "" : ` (code ${exitCode})`}`),
          );
          return;
        }
        const id = nextId++;
        const t = setTimeout(() => {
          pending.delete(id);
          reject(new AgentCallError("TIMEOUT", `${method} did not answer within ${callTimeoutMs} ms`));
        }, callTimeoutMs);
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(t);
            resolve(v as T);
          },
          reject: (e) => {
            clearTimeout(t);
            reject(e);
          },
        });
        socket.write(JSON.stringify({ id, method, params }) + "\n");
      });
    },
  };
}

/** Turns an exit before the hello into an error that says what to do. Exported for tests. */
export function explainEarlyExit(code: number | null, output: string): JavaAgentLaunchError {
  if (/java\.instrument|libinstrument|instrument\.dll/i.test(output)) {
    return new JavaAgentLaunchError(
      "This app's Java runtime has no java.instrument module, so it cannot load the Ottie agent.",
      "Rebuild the app's runtime with the module (jlink or jpackage: --add-modules java.instrument), or run the app's jar with a full JDK or JRE (javaHome).",
    );
  }
  if (/UnsupportedClassVersionError/.test(output)) {
    return new JavaAgentLaunchError(
      "This Java runtime is older than Java 8.",
      "The Ottie agent needs Java 8 or later.",
    );
  }
  return new JavaAgentLaunchError(
    `The app exited (code ${code}) before the Java agent connected.`,
    agentAdvice(output),
  );
}

function agentAdvice(output: string): string | undefined {
  const line = output.split("\n").find((l) => l.includes("[ottie-java-agent]"));
  return line ? `The agent said: ${line.trim()}` : undefined;
}
