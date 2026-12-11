// SPDX-License-Identifier: Apache-2.0
// The local session behind `ottie snapshot`, `ottie try` and `ottie close` (#225).
//
// A coding agent calls these as separate shell commands, but a page or app has to stay open between them (the refs
// of one snapshot are what the next `try` points at). So the first command starts a small background process per
// project, the session daemon, which holds the kernel, the open targets and the latest snapshots; later commands talk
// to it. This is the shape of vercel-labs/agent-browser's daemon and of `@playwright/cli`'s sessions (studied, not
// copied). How it stays safe (Threat Model T2):
//
// - No network port: a Unix domain socket in a private folder (0700, owned by the user) under the temp folder, or a
//   named pipe on Windows. Every request also carries a random per-session token, read from a 0600 file next to it.
// - The allow-list comes from `ottie.config.json` (`authoring.allowOrigins`, `authoring.allowApps`), never from the
//   command line, so the agent cannot widen it with a flag. Every request carries a fingerprint of the config file:
//   when the file changed, the daemon closes everything and exits, and the next command starts a fresh one.
// - It exits after a quiet spell (15 minutes; `OTTIE_SESSION_IDLE_MS`), on `ottie close`, and on SIGINT/SIGTERM/SIGHUP,
//   closing the pages and apps it opened (desktop apps are launched fresh, never attached to) and removing its files.

import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProjectConfig, resolveJournalPath } from "../config.js";
import { createLocalKernel } from "../commands/run.js";
import { TargetNotAllowedError } from "./allowlist.js";
import { AuthoringSession } from "./session.js";
import type { SnapshotArgs, SnapshotOutput, TryStepArgs, TryStepOutput } from "./session.js";

/** The hidden CLI command that runs the daemon. Not for people: the first `ottie snapshot` or `ottie try` starts it. */
export const SESSION_DAEMON_COMMAND = "__session-daemon";
export const DEFAULT_SESSION_IDLE_MS = 15 * 60_000;
const START_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000;

export interface SessionEndpoint {
  /** The private per-user folder (POSIX), or the temp folder (Windows). */
  readonly dir: string;
  /** The socket path, or the named pipe on Windows. */
  readonly socket: string;
  /** `{ pid, token }`, mode 0600. */
  readonly infoFile: string;
}

interface SessionInfo {
  readonly pid: number;
  readonly token: string;
}

export type SessionOp = "snapshot" | "try" | "close" | "status";

export interface SessionStatus {
  readonly pid: number;
  readonly allowOrigins: readonly string[];
  readonly allowApps: readonly string[];
  readonly targets: { readonly web: readonly string[]; readonly desktop: readonly string[] };
  readonly current?: string;
}

/** CLI-level snapshot arguments: as `SnapshotArgs`, but the session fills in the target when none is given. */
export type SessionSnapshotArgs = SnapshotArgs;
/** CLI-level try arguments: as `TryStepArgs`, with the target optional (default: the last target snapshotted). */
export type SessionTryArgs = Omit<TryStepArgs, "targetId"> & { readonly targetId?: string };

export type SessionResponse =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string; readonly code?: string };

const userKey = (): string => {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid !== undefined) return String(uid);
  return createHash("sha256").update(userInfo().username).digest("hex").slice(0, 8);
};

/** Where the session for the project in `cwd` listens. One session per project folder and user. */
export function sessionEndpoint(cwd: string): SessionEndpoint {
  const project = existsSync(cwd) ? realpathSync(cwd) : resolve(cwd);
  const id = createHash("sha256").update(project).digest("hex").slice(0, 16);
  if (process.platform === "win32") {
    return {
      dir: tmpdir(), // per user on Windows (%LOCALAPPDATA%\Temp)
      socket: `\\\\.\\pipe\\ottie-session-${userKey()}-${id}`,
      infoFile: join(tmpdir(), `ottie-session-${id}.json`),
    };
  }
  // Unix socket paths are limited to ~104 bytes (macOS): fall back to /tmp when the temp folder is deep.
  let dir = join(tmpdir(), `ottie-${userKey()}`);
  if (Buffer.byteLength(join(dir, `${id}.sock`)) > 100) dir = join("/tmp", `ottie-${userKey()}`);
  return { dir, socket: join(dir, `${id}.sock`), infoFile: join(dir, `${id}.json`) };
}

/** Creates the private folder, and refuses one another user could have planted or can read. */
function ensurePrivateDir(endpoint: SessionEndpoint): void {
  if (process.platform === "win32") return;
  mkdirSync(endpoint.dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(endpoint.dir);
  const uid = typeof process.getuid === "function" ? process.getuid() : st.uid;
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o077) !== 0) {
    throw new Error(
      `Refusing to use ${endpoint.dir} for the Ottie session: it must be a folder owned by you with mode 0700.`,
    );
  }
}

/** A fingerprint of the project's config file: a changed file (a new allow-list, other plugins) means a new session. */
export function configFingerprint(cwd: string): string {
  const path = resolve(cwd, "ottie.config.json");
  return existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "none";
}

function readInfo(endpoint: SessionEndpoint): SessionInfo | undefined {
  try {
    const raw = JSON.parse(readFileSync(endpoint.infoFile, "utf8")) as Partial<SessionInfo>;
    return typeof raw.pid === "number" && typeof raw.token === "string"
      ? { pid: raw.pid, token: raw.token }
      : undefined;
  } catch {
    return undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** One request on a fresh connection: a JSON line out, a JSON line back. Rejects when nothing listens. */
function send(socketPath: string, message: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<SessionResponse> {
  return new Promise((resolveResponse, reject) => {
    const socket = createConnection(socketPath);
    let data = "";
    let answered = false;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`The Ottie session did not answer within ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(message)}\n`));
    socket.on("data", (chunk: string) => {
      data += chunk;
      const nl = data.indexOf("\n");
      if (nl >= 0 && !answered) {
        answered = true;
        clearTimeout(timer);
        socket.end();
        try {
          resolveResponse(JSON.parse(data.slice(0, nl)) as SessionResponse);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      if (!answered) reject(err);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      if (!answered) reject(Object.assign(new Error("The Ottie session closed the connection"), { code: "ECLOSED" }));
    });
  });
}

/** The CLI's own entry point (`dist/bin.js`), which the daemon is started with. */
function cliEntry(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = resolve(here, "..", "bin.js");
  if (existsSync(built)) return built;
  // Running from the TypeScript sources (tests): the built CLI next to them.
  return resolve(here, "..", "..", "dist", "bin.js");
}

/** Starts the daemon for `cwd` and waits until it listens. */
async function startDaemon(cwd: string): Promise<void> {
  const child = spawn(process.execPath, [cliEntry(), SESSION_DAEMON_COMMAND], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  await new Promise<void>((resolveStarted, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`The Ottie session did not start within ${START_TIMEOUT_MS / 1000}s. ${err.trim()}`.trim()));
    }, START_TIMEOUT_MS);
    const onData = (chunk: string) => {
      out += chunk;
      if (/^(ready|running)$/m.test(out)) {
        clearTimeout(timer);
        resolveStarted();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (chunk: string) => (err += chunk));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (/^(ready|running)$/m.test(out)) resolveStarted();
      else reject(new Error(`The Ottie session failed to start (exit ${code}): ${err.trim() || "no output"}`));
    });
  });
  // From here on the daemon runs on its own: stop listening to it, and let this process exit.
  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();
}

async function waitUntilGone(pid: number, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
}

/**
 * Sends one request to the project's session, starting it first when none runs (except for `close` and `status`,
 * which never start one). A session started with another version of `ottie.config.json` is replaced.
 */
export async function callSession(cwd: string, op: SessionOp, args: unknown = {}): Promise<SessionResponse> {
  const endpoint = sessionEndpoint(cwd);
  const fingerprint = configFingerprint(cwd);
  for (let attempt = 0; attempt < 3; attempt++) {
    const info = readInfo(endpoint);
    let response: SessionResponse | undefined;
    if (info) {
      try {
        response = await send(endpoint.socket, { token: info.token, fingerprint, op, args });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (!["ENOENT", "ECONNREFUSED", "ECLOSED", "EPIPE", "ECONNRESET"].includes(code ?? "")) throw err;
      }
    }
    if (!response) {
      if (op === "close" || op === "status")
        return { ok: false, error: "No Ottie session is running.", code: "NO_SESSION" };
      ensurePrivateDir(endpoint);
      await startDaemon(cwd);
      continue;
    }
    if (!response.ok && response.code === "CONFIG_CHANGED" && info) {
      await waitUntilGone(info.pid);
      if (op === "close") return { ok: true, result: { closed: true } };
      continue;
    }
    return response;
  }
  throw new Error("Could not reach the Ottie session: run `ottie close` and try again.");
}

export interface SessionDaemonOptions {
  readonly cwd: string;
  /** Exit after this long without a request (default: `OTTIE_SESSION_IDLE_MS`, or 15 minutes). */
  readonly idleMs?: number;
}

/** Runs the session daemon until `close`, a config change, the idle timeout or a signal. */
export async function runSessionDaemon(options: SessionDaemonOptions): Promise<void> {
  const { cwd } = options;
  const envIdle = Number.parseInt(process.env["OTTIE_SESSION_IDLE_MS"] ?? "", 10);
  const idleMs = options.idleMs ?? (Number.isFinite(envIdle) && envIdle > 0 ? envIdle : DEFAULT_SESSION_IDLE_MS);
  const endpoint = sessionEndpoint(cwd);
  ensurePrivateDir(endpoint);

  // Only the ready line goes to stdout: plugins log to stderr.
  const ready = (line: string) => process.stdout.write(`${line}\n`);
  console.log = console.error;
  console.info = console.error;

  // Another daemon for this project already answers: leave it be.
  const existing = readInfo(endpoint);
  if (existing && isAlive(existing.pid)) {
    try {
      await send(endpoint.socket, { token: existing.token, op: "ping" }, 5_000);
      ready("running");
      return;
    } catch {
      // A stale file: replaced below.
    }
  }
  if (process.platform !== "win32") rmSync(endpoint.socket, { force: true });

  const fingerprint = configFingerprint(cwd);
  const config = loadProjectConfig(cwd);
  const allowOrigins = [...(config.authoring?.allowOrigins ?? [])];
  const allowApps = [...(config.authoring?.allowApps ?? [])];
  const kernel = await createLocalKernel(resolveJournalPath(cwd), cwd);
  const session = new AuthoringSession({ kernel, source: "cli", allowedOrigins: allowOrigins, allowedApps: allowApps });
  const token = randomBytes(32).toString("hex");
  let lastTarget: string | undefined;
  let lastWebTarget: string | undefined;

  let stopping: Promise<void> | undefined;
  const server: Server = createServer();
  let idleTimer: NodeJS.Timeout | undefined;
  let finished!: () => void;
  const done = new Promise<void>((r) => (finished = r));

  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      if (idleTimer) clearTimeout(idleTimer);
      await new Promise<void>((r) => (server.listening ? server.close(() => r()) : r()));
      try {
        await session.dispose();
      } finally {
        await kernel.dispose().catch(() => undefined);
        if (readInfo(endpoint)?.token === token) rmSync(endpoint.infoFile, { force: true });
        if (process.platform !== "win32") {
          rmSync(endpoint.socket, { force: true });
          try {
            rmdirSync(endpoint.dir); // only when no other project's session is in it
          } catch {
            // Not empty: another session lives there.
          }
        }
        finished();
      }
    })();
    return stopping;
  };
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => void stop(), idleMs);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => void stop());

  const snapshot = async (args: SessionSnapshotArgs): Promise<SnapshotOutput> => {
    let effective: SnapshotArgs = args;
    if (args.url && !args.targetId && lastWebTarget) {
      // One page per session, as a person would use one tab: --url navigates it.
      effective = { ...args, targetId: lastWebTarget };
    } else if (!args.url && !args.app && !args.targetId) {
      if (!lastTarget) throw new Error("Nothing is open in this session: pass --url or --app.");
      effective = { ...args, targetId: lastTarget };
    }
    let out: SnapshotOutput;
    try {
      out = await session.snapshot(effective);
    } catch (err) {
      // The page was closed under us (the browser quit): open a new one.
      if (effective !== args && args.url && /not found on any loaded driver/.test(String(err))) {
        lastWebTarget = undefined;
        out = await session.snapshot(args);
      } else throw err;
    }
    lastTarget = out.targetId;
    if (out.surface === "web" || out.surface === "electron") lastWebTarget = out.targetId;
    return out;
  };

  const tryStep = async (args: SessionTryArgs): Promise<TryStepOutput> => {
    const targetId = args.targetId ?? lastTarget;
    if (!targetId) throw new Error("Nothing is open in this session: run `ottie snapshot --url <url>` first.");
    return session.tryStep({ ...args, targetId });
  };

  // One request at a time: two commands must not drive the same page at once.
  let queue: Promise<unknown> = Promise.resolve();
  const handle = async (request: Record<string, unknown>): Promise<SessionResponse> => {
    const op = request["op"];
    if (op === "ping") return { ok: true, result: { pid: process.pid } };
    if (request["fingerprint"] !== fingerprint) {
      void stop();
      return {
        ok: false,
        code: "CONFIG_CHANGED",
        error: "ottie.config.json changed: this session closed, and the next command starts a fresh one.",
      };
    }
    const args = (request["args"] ?? {}) as Record<string, unknown>;
    switch (op) {
      case "snapshot":
        return { ok: true, result: await snapshot(args as SessionSnapshotArgs) };
      case "try":
        return { ok: true, result: await tryStep(args as unknown as SessionTryArgs) };
      case "status": {
        const status: SessionStatus = {
          pid: process.pid,
          allowOrigins,
          allowApps,
          targets: session.openTargets(),
          ...(lastTarget ? { current: lastTarget } : {}),
        };
        return { ok: true, result: status };
      }
      case "close": {
        const targets = session.openTargets();
        void stop();
        return { ok: true, result: { closed: true, targets } };
      }
      default:
        return { ok: false, error: `Unknown session request "${String(op)}"` };
    }
  };

  const onConnection = (socket: Socket) => {
    socket.setEncoding("utf8");
    let data = "";
    socket.on("error", () => undefined);
    socket.on("data", (chunk: string) => {
      data += chunk;
      const nl = data.indexOf("\n");
      if (nl < 0) {
        if (data.length > 1_000_000) socket.destroy();
        return;
      }
      const line = data.slice(0, nl);
      data = "";
      socket.pause();
      let request: Record<string, unknown>;
      try {
        request = JSON.parse(line) as Record<string, unknown>;
      } catch {
        socket.end(`${JSON.stringify({ ok: false, error: "Malformed request" })}\n`);
        return;
      }
      if (typeof request["token"] !== "string" || !sameToken(request["token"], token)) {
        socket.end(
          `${JSON.stringify({ ok: false, error: "Not authorized for this session", code: "UNAUTHORIZED" })}\n`,
        );
        return;
      }
      armIdle();
      const run = queue.then(async (): Promise<SessionResponse> => {
        try {
          return await handle(request);
        } catch (err) {
          return {
            ok: false,
            error: session.mask(err instanceof Error ? err.message : String(err)),
            ...(err instanceof TargetNotAllowedError ? { code: "TARGET_NOT_ALLOWED" } : {}),
          };
        }
      });
      queue = run.then(armIdle, armIdle);
      void run.then((response) => socket.end(`${JSON.stringify(response)}\n`));
    });
  };

  server.on("connection", onConnection);
  // Another project's session may remove the shared folder as it exits (when it was the last one in it): make it again.
  for (let attempt = 0; ; attempt++) {
    ensurePrivateDir(endpoint);
    try {
      await new Promise<void>((resolveListen, reject) => {
        server.once("error", reject);
        server.listen(endpoint.socket, () => {
          server.off("error", reject);
          resolveListen();
        });
      });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" || attempt >= 4) throw err;
    }
  }
  if (process.platform !== "win32") chmodSync(endpoint.socket, 0o600);
  writeFileSync(endpoint.infoFile, JSON.stringify({ pid: process.pid, token } satisfies SessionInfo), { mode: 0o600 });
  armIdle();
  ready("ready");
  // The client stops reading after the ready line: nothing more may go to stdout or stderr.
  const quiet = () => undefined;
  process.stdout.on("error", quiet);
  process.stderr.on("error", quiet);
  console.log = quiet;
  console.info = quiet;
  console.warn = quiet;
  console.error = quiet;
  await done;
}
