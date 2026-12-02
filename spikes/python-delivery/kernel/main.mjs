// Stand-in for the Taskwright kernel (G-S03): newline-delimited JSON-RPC 2.0 over stdio.
// It answers just enough for the Python side to prove the round trip: `hello` and `shutdown`.
// Plain JavaScript with no imports beyond node:readline, so it bundles into a single executable as is.

import { createInterface } from "node:readline";

const KERNEL_VERSION = "0.0.0-spike";

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    fail(null, -32700, "parse error");
    return;
  }
  switch (request.method) {
    case "hello":
      reply(request.id, {
        kernel: KERNEL_VERSION,
        runtime: typeof Bun === "undefined" ? `node ${process.version}` : `bun ${Bun.version}`,
        platform: `${process.platform}-${process.arch}`,
        greeting: `hello, ${request.params?.name ?? "world"}`,
      });
      break;
    case "shutdown":
      reply(request.id, { ok: true });
      lines.close();
      break;
    default:
      fail(request.id, -32601, `unknown method: ${request.method}`);
  }
});
lines.on("close", () => process.exit(0));
