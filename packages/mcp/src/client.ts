import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { JSON_RPC_VERSION } from "@taskwright/protocol";
import type { JsonRpcReply, McpToolCallResult, McpToolDefinition } from "./server.js";
import { MCP_PROTOCOL_VERSION } from "./server.js";

/**
 * Lightweight stdio MCP JSON-RPC 2.0 client used by integration tests and tooling.
 */
export class McpStdioClient {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private readonly rl;

  constructor(
    private readonly output: Writable,
    input: Readable,
  ) {
    this.rl = createInterface({ input, crlfDelay: Infinity });
    this.rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: JsonRpcReply;
      try {
        msg = JSON.parse(trimmed) as JsonRpcReply;
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const waiter = this.pending.get(msg.id);
        if (waiter) {
          this.pending.delete(msg.id);
          if (msg.error) {
            waiter.reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
          } else {
            waiter.resolve(msg.result);
          }
        }
      }
    });
    this.rl.on("close", () => {
      for (const [, waiter] of this.pending) {
        waiter.reject(new Error("MCP stream closed before reply arrived"));
      }
      this.pending.clear();
    });
  }

  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.output.write(
        `${JSON.stringify({
          jsonrpc: JSON_RPC_VERSION,
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        })}\n`,
      );
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.output.write(
      `${JSON.stringify({
        jsonrpc: JSON_RPC_VERSION,
        method,
        ...(params !== undefined ? { params } : {}),
      })}\n`,
    );
  }

  async initialize(): Promise<{ protocolVersion: string; serverInfo: { name: string; version: string } }> {
    const res = await this.request<{ protocolVersion: string; serverInfo: { name: string; version: string } }>(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "taskwright-mcp-client", version: "0.0.0" },
      },
    );
    this.notify("notifications/initialized");
    return res;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const res = await this.request<{ tools: McpToolDefinition[] }>("tools/list");
    return res.tools;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    return this.request<McpToolCallResult>("tools/call", { name, arguments: args });
  }

  close(): void {
    this.rl.close();
  }
}
