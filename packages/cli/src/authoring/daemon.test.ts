// The session behind `ottie snapshot` and `ottie try` (#225), with no browser: the allow-list, the private socket and
// token, config changes and the idle exit. The web fixture tests are in cli.browser.test.ts. These start the built CLI
// (`dist/bin.js`) as the daemon, so they need `pnpm build` first, as cli.test.ts does.
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../cli.js";
import { loadProjectConfig } from "../config.js";
import { callSession, sessionEndpoint } from "./daemon.js";
import type { SessionStatus } from "./daemon.js";

const dirs: string[] = [];

function project(config?: unknown): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tw-session-")));
  dirs.push(dir);
  if (config !== undefined) writeFileSync(join(dir, "ottie.config.json"), JSON.stringify(config));
  return dir;
}

async function cli(argv: readonly string[], cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, { cwd, stdout: (l) => stdout.push(l), stderr: (l) => stderr.push(l) });
  return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function status(cwd: string): Promise<SessionStatus> {
  const res = await callSession(cwd, "status");
  if (!res.ok) throw new Error(res.error);
  return res.result as SessionStatus;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (!dir) continue;
    await cli(["close"], dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ottie snapshot / try session (#225)", () => {
  it("reads authoring.allowOrigins and allowApps from ottie.config.json, and rejects a malformed list", () => {
    const dir = project({ authoring: { allowOrigins: ["https://portal.example.com"], allowApps: ["TextEdit"] } });
    expect(loadProjectConfig(dir).authoring).toEqual({
      allowOrigins: ["https://portal.example.com"],
      allowApps: ["TextEdit"],
    });
    writeFileSync(
      join(dir, "ottie.config.json"),
      JSON.stringify({ authoring: { allowOrigins: "https://portal.example.com" } }),
    );
    expect(() => loadProjectConfig(dir)).toThrow(/"authoring.allowOrigins" .* expected an array of non-empty strings/);
    writeFileSync(join(dir, "ottie.config.json"), JSON.stringify({ authoring: ["https://portal.example.com"] }));
    expect(() => loadProjectConfig(dir)).toThrow(/Invalid "authoring"/);
  });

  it("refuses an off-list URL or app, with no allow-list at all and with one, and never widens it from a flag", async () => {
    const bare = project();
    const denied = await cli(["snapshot", "--url", "https://evil.example/steal"], bare);
    expect(denied.code).toBe(1);
    expect(denied.stderr).toMatch(
      /^TARGET_NOT_ALLOWED: Origin "https:\/\/evil\.example" is not in the session allow-list/,
    );
    expect(denied.stderr).toContain('"authoring": { "allowOrigins"');

    const listed = project({
      plugins: [],
      authoring: { allowOrigins: ["http://127.0.0.1:9"], allowApps: ["TextEdit"] },
    });
    const offList = await cli(["snapshot", "--url", "https://evil.example/", "--json"], listed);
    expect(offList.code).toBe(1);
    expect(JSON.parse(offList.stdout)).toMatchObject({ code: "TARGET_NOT_ALLOWED" });
    const app = await cli(["snapshot", "--app", "Terminal"], listed);
    expect(app.code).toBe(1);
    expect(app.stderr).toMatch(/Desktop app "Terminal" is not in the session allow-list/);
    // There is no --allow-origin flag: the list is only ever the project's config.
    const flag = await cli(
      ["snapshot", "--url", "https://evil.example/", "--allow-origin", "https://evil.example"],
      listed,
    );
    expect(flag.code).toBe(1);
    expect(flag.stderr).toMatch(/Unknown option '--allow-origin'/);
    expect((await status(listed)).allowOrigins).toEqual(["http://127.0.0.1:9"]);
  });

  it("listens on a private socket with a token, and answers nobody without it", async () => {
    const dir = project({ plugins: [] });
    await cli(["snapshot", "--url", "https://evil.example/"], dir); // starts the session
    const endpoint = sessionEndpoint(dir);
    expect(statSync(endpoint.dir).mode & 0o777).toBe(0o700);
    expect(statSync(endpoint.infoFile).mode & 0o777).toBe(0o600);
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(endpoint.socket);
      let data = "";
      socket.on("connect", () => socket.write(`${JSON.stringify({ token: "guess", op: "close" })}\n`));
      socket.on("data", (c) => (data += String(c)));
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    expect(JSON.parse(answer)).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect((await status(dir)).pid).toBeGreaterThan(0); // still running: the bad request closed nothing
  });

  it("starts a fresh session when ottie.config.json changes, so a new allow-list applies at once", async () => {
    const dir = project({ plugins: [] });
    const denied = await cli(["snapshot", "--url", "http://127.0.0.1:9/"], dir);
    expect(denied.stderr).toMatch(/TARGET_NOT_ALLOWED/);
    const first = await status(dir);
    expect(first.allowOrigins).toEqual([]);

    writeFileSync(
      join(dir, "ottie.config.json"),
      JSON.stringify({ plugins: [], authoring: { allowOrigins: ["http://127.0.0.1:9"] } }),
    );
    // The old session sees the new file, closes itself, and `status` (which never starts one) finds none.
    await expect(status(dir)).rejects.toThrow(/No Ottie session is running/);
    await waitFor(() => !isAlive(first.pid));
    // The next command starts a session with the new list: the origin passes the allow-list, and fails further on
    // only because this project loads no web driver.
    const allowed = await cli(["snapshot", "--url", "http://127.0.0.1:9/"], dir);
    expect(allowed.code).toBe(1);
    expect(allowed.stderr).not.toMatch(/TARGET_NOT_ALLOWED/);
    expect(allowed.stderr).toMatch(/Web driver "playwright" with openPage\(\) is not loaded/);
    expect((await status(dir)).allowOrigins).toEqual(["http://127.0.0.1:9"]);
  });

  it("try and snapshot explain what is missing; close stops the session and removes its files", async () => {
    const dir = project({ plugins: [] });
    expect((await cli(["close"], dir)).stdout).toBe("No Ottie session is running.");
    const noTarget = await cli(["try", "--selector", "id=x", "--action", "read"], dir);
    expect(noTarget.code).toBe(1);
    expect(noTarget.stderr).toMatch(/Nothing is open in this session/);
    const usage = await cli(["try", "--action", "read"], dir);
    expect(usage.code).toBe(1);
    expect(usage.stderr).toContain("ottie try");
    const badAction = await cli(["try", "--action", "submit", "--ref", "e1"], dir);
    expect(badAction.stderr).toMatch(/--action must be one of click, fill/);

    const { pid } = await status(dir);
    const endpoint = sessionEndpoint(dir);
    const closed = await cli(["close", "--json"], dir);
    expect(JSON.parse(closed.stdout)).toMatchObject({ closed: true, targets: { web: [], desktop: [] } });
    await waitFor(() => !isAlive(pid));
    expect(existsSync(endpoint.infoFile)).toBe(false);
    expect(existsSync(endpoint.socket)).toBe(false);
  });

  it("exits on its own after a quiet spell (OTTIE_SESSION_IDLE_MS)", async () => {
    const dir = project({ plugins: [] });
    const previous = process.env["OTTIE_SESSION_IDLE_MS"];
    process.env["OTTIE_SESSION_IDLE_MS"] = "1500"; // the daemon inherits it
    try {
      await cli(["snapshot", "--url", "https://evil.example/"], dir);
    } finally {
      if (previous === undefined) delete process.env["OTTIE_SESSION_IDLE_MS"];
      else process.env["OTTIE_SESSION_IDLE_MS"] = previous;
    }
    const { pid } = await status(dir);
    await waitFor(() => !isAlive(pid));
    expect(existsSync(sessionEndpoint(dir).infoFile)).toBe(false);
    expect((await cli(["close"], dir)).stdout).toBe("No Ottie session is running.");
  });
});
