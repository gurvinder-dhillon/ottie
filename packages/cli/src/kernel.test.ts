import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./index.js";
import { runKernelServer } from "./commands/kernel.js";

// PH1-T01: `ottie kernel --stdio`, the server SDK clients in other languages talk to. No browser here: the web
// and desktop paths are exercised from Python in python/ottie/tests/test_kernel.py (the ci job's browser steps).

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "tw-kernel-"));
  dirs.push(dir);
  expect(await runCli(["init"], { cwd: dir, stdout: () => {}, stderr: () => {} })).toBe(0);
  return dir;
}

/** Sends requests one line each, closes stdin, and returns the replies in order. */
async function exchange(cwd: string, requests: unknown[], library = false): Promise<Array<Record<string, unknown>>> {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on("data", (c: Buffer) => chunks.push(c.toString()));
  const done = runKernelServer({ cwd, input, output, ...(library ? { library: true } : {}) });
  for (const r of requests) input.write(JSON.stringify(r) + "\n");
  input.end();
  await done;
  return chunks
    .join("")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const rpc = (id: number, method: string, params: unknown) => ({ jsonrpc: "2.0", id, method, params });

describe("ottie kernel --stdio (PH1-T01)", () => {
  it("handshakes, journals steps for a client, and answers in order", async () => {
    const replies = await exchange(await project(), [
      rpc(1, "kernel/hello", { client: "test", protocolVersion: "0.1.0" }),
      rpc(2, "journal/runBegin", { runId: "r1" }),
      rpc(3, "journal/stepBegin", { runId: "r1", seq: 0, name: "pay" }),
      rpc(4, "journal/stepFailed", { runId: "r1", name: "pay", error: "card declined" }),
      rpc(5, "journal/stepBegin", { runId: "r1", seq: 0, name: "pay" }),
      rpc(6, "journal/events", { runId: "r1" }),
    ]);
    expect(replies.map((r) => r["id"])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(replies[0]?.["result"]).toMatchObject({ protocolVersion: "0.1.0", drivers: ["playwright"] });
    expect(replies[2]?.["result"]).toEqual({ decision: "run", attempt: 1 });
    // The failed, unprotected step was started and not finished: on the next attempt the journal pauses it.
    expect(replies[4]?.["result"]).toMatchObject({ decision: "pause" });
    const events = (replies[5]?.["result"] as { events: Array<{ type: string }> }).events.map((e) => e.type);
    expect(events).toEqual(expect.arrayContaining(["run.started", "step.started", "step.failed", "step.paused"]));
  });

  it("reports unknown methods, invalid parameters and missing drivers with machine-readable codes", async () => {
    const replies = await exchange(await project(), [
      rpc(1, "kernel/nope", {}),
      rpc(2, "target/openWeb", {}),
      rpc(3, "target/launchDesktop", { app: "com.example.App" }), // `init` configures no desktop driver
      rpc(4, "locator/count", { targetId: "missing", selector: "id=x" }),
    ]);
    expect(replies[0]?.["error"]).toMatchObject({ code: -32601 });
    expect(replies[1]?.["error"]).toMatchObject({ data: { code: "INVALID" } });
    expect(replies[2]?.["error"]).toMatchObject({ data: { code: "DRIVER_UNAVAILABLE" } });
    expect(String((replies[2]?.["error"] as { message: string }).message)).toContain("ottie.config.json");
    expect(replies[3]?.["error"]).toMatchObject({ data: { code: "TARGET_NOT_FOUND" } });
  });

  it("launches with the desktop driver a launch names (PH2-T11)", async () => {
    const replies = await exchange(await project(), [
      rpc(1, "target/launchDesktop", {
        app: "/apps/a.jar",
        driverId: "provider-java",
        driverOptions: { javaHome: "/j" },
      }),
      rpc(2, "target/launchDesktop", { app: "/apps/a.jar", driverOptions: "not an object" }),
    ]);
    expect(String((replies[0]?.["error"] as { message: string }).message)).toContain('"provider-java" driver');
    expect(replies[1]?.["error"]).toMatchObject({ data: { code: "INVALID" } });
    const empty = mkdtempSync(join(tmpdir(), "tw-kernel-library-"));
    dirs.push(empty);
    const [lib] = await exchange(empty, [rpc(1, "target/launchDesktop", { app: "x", driverId: "nope" })], true);
    expect(lib?.["error"]).toMatchObject({ data: { code: "DRIVER_UNAVAILABLE" } });
    expect(String((lib?.["error"] as { message: string }).message)).toContain('no desktop driver "nope"');
  });

  it("library mode needs no project, loads drivers only on first use, and writes nothing in the working folder", async () => {
    const empty = mkdtempSync(join(tmpdir(), "tw-kernel-library-"));
    dirs.push(empty);
    const replies = await exchange(
      empty,
      [
        rpc(1, "kernel/hello", { client: "test", protocolVersion: "0.1.0" }),
        rpc(2, "journal/runBegin", { runId: "lib-1" }),
      ],
      true,
    );
    expect(replies[0]?.["result"]).toMatchObject({ drivers: [] }); // nothing loaded until a page or app is opened
    expect(replies[1]?.["result"]).toMatchObject({ status: "running" }); // a journal, but a temporary one
    expect(readdirSync(empty)).toEqual([]);
  });
});
