import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { getExecutor } from "@taskwright/journal";
import { createRuntime } from "@taskwright/sdk";
import { loadWorkflowModule, resolveJournalPath, resolveRunScope } from "../config.js";
import { createLocalKernel, generateRunId } from "./run.js";

export interface DevServerOptions {
  readonly cwd: string;
  readonly host?: string;
  readonly port?: number;
  readonly dbPath?: string;
  readonly environment?: string;
}

export interface DevServerHandle {
  readonly url: string;
  readonly port: number;
  readonly dbPath: string;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Starts the single-process Taskwright local dev runtime (kernel + SQLite journal + HTTP API)
 * with no external services required.
 */
export async function startDevServer(options: DevServerOptions): Promise<DevServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 4170;
  const dbPath = resolveJournalPath(options.cwd, options.dbPath, options.environment);

  const kernel = await createLocalKernel(dbPath, options.cwd, options.environment);
  const runtime = createRuntime({ kernel, ...resolveRunScope(options.cwd, options.environment) });
  const executor = getExecutor(kernel.services);

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const method = req.method ?? "GET";
        const url = new URL(req.url ?? "/", `http://${host}`);
        const path = url.pathname;

        if (method === "GET" && path === "/health") {
          const runs = await executor.listRuns();
          sendJson(res, 200, {
            ok: true,
            mode: "dev",
            db: dbPath,
            runs: runs.length,
          });
          return;
        }

        if (method === "GET" && path === "/runs") {
          const runs = await executor.listRuns();
          const items = await Promise.all(
            runs.map(async (run) => ({
              ...run,
              summary: await executor.eventSummary(run.runId),
            })),
          );
          sendJson(res, 200, { runs: items });
          return;
        }

        if (method === "GET" && path.startsWith("/runs/")) {
          const runId = decodeURIComponent(path.slice("/runs/".length));
          const run = await executor.getRun(runId);
          if (!run) {
            sendJson(res, 404, { error: `Run "${runId}" not found` });
            return;
          }
          const [steps, summary, events] = await Promise.all([
            executor.steps(runId),
            executor.eventSummary(runId),
            executor.events(runId),
          ]);
          sendJson(res, 200, { run, steps, summary, events });
          return;
        }

        if (method === "POST" && path === "/runs") {
          const body = await readJsonBody(req);
          const flowFile = body["flow"];
          if (typeof flowFile !== "string" || flowFile.trim().length === 0) {
            sendJson(res, 400, { error: 'Missing required string field "flow"' });
            return;
          }
          const exportName = typeof body["export"] === "string" ? body["export"] : undefined;
          const runId =
            typeof body["runId"] === "string" && body["runId"].trim().length > 0 ? body["runId"] : generateRunId();
          const input = body["input"] ?? {};

          const flow = await loadWorkflowModule(options.cwd, flowFile, exportName);
          const outcome = await runtime.run(flow, input, { runId, trigger: { kind: "dev" } });
          const [summary, events] = await Promise.all([runtime.eventSummary(runId), runtime.events(runId)]);
          sendJson(res, 200, { runId, flowId: flow.id, outcome, summary, events });
          return;
        }

        sendJson(res, 404, { error: `Not found: ${method} ${path}` });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: message });
      }
    })();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;
  let closed = false;

  return {
    url: `http://${host}:${port}`,
    port,
    dbPath,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
      await kernel.dispose();
    },
  };
}
