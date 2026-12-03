import { parseArgs } from "node:util";
import { formatRunEventsJsonl } from "@taskwright/protocol";
import { startDevServer } from "./commands/dev.js";
import { initProject } from "./commands/init.js";
import { executeFlow, traceDirFor } from "./commands/run.js";
import { inspectRun, listRuns } from "./commands/runs.js";

export interface CliIo {
  readonly cwd?: string;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  /** Optional signal to stop `dev` in tests. */
  readonly signal?: AbortSignal;
}

const HELP_TEXT = `taskwright — local CLI for Taskwright automations

Usage:
  taskwright init [dir] [--force]
  taskwright run <flow-file> [--input <json> | --input-file <path>] [--run-id <id>] [--env <name>] [--export <name>] [--db <path>] [--trace] [--update-lockfile] [--json] [--events]
  taskwright runs [run-id] [--project <name>] [--env <name>] [--status <status>] [--parent <run-id>] [--db <path>] [--json] [--events]
  taskwright dev [--port <port>] [--host <host>] [--db <path>]
`;

export async function runCli(argv: readonly string[], io: CliIo = {}): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const out = io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));

  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help" || command === "help") {
    out(HELP_TEXT.trimEnd());
    return 0;
  }

  if (command === "-v" || command === "--version") {
    out("0.0.0");
    return 0;
  }

  try {
    switch (command) {
      case "init": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            force: { type: "boolean", default: false },
          },
        });
        const targetDir = parsed.positionals[0];
        const result = initProject({
          cwd,
          ...(targetDir !== undefined ? { targetDir } : {}),
          force: Boolean(parsed.values.force),
        });
        out(`Initialized Taskwright project in ${result.dir}`);
        for (const file of result.created) {
          out(`  create ${file}`);
        }
        return 0;
      }

      case "run": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            input: { type: "string", short: "i" },
            "input-file": { type: "string" },
            "run-id": { type: "string" },
            env: { type: "string" },
            export: { type: "string" },
            db: { type: "string" },
            trace: { type: "boolean", default: false },
            "update-lockfile": { type: "boolean", default: false },
            json: { type: "boolean", default: false },
            events: { type: "boolean", default: false },
          },
        });

        const flowFile = parsed.positionals[0];
        if (!flowFile) {
          err("Usage: taskwright run <flow-file> [--input <json>] [--run-id <id>] [--db <path>] [--json] [--events]");
          return 1;
        }

        let input: unknown = {};
        if (parsed.values.input !== undefined) {
          input = JSON.parse(parsed.values.input) as unknown;
        }

        const res = await executeFlow({
          cwd,
          flowFile,
          input,
          ...(parsed.values["input-file"] !== undefined ? { inputFile: parsed.values["input-file"] } : {}),
          ...(parsed.values["run-id"] !== undefined ? { runId: parsed.values["run-id"] } : {}),
          ...(parsed.values.export !== undefined ? { exportName: parsed.values.export } : {}),
          ...(parsed.values.db !== undefined ? { dbPath: parsed.values.db } : {}),
          ...(parsed.values.env !== undefined ? { environment: parsed.values.env } : {}),
          // Trace bundles live next to the journal: .taskwright/traces/<run id>/ (PH1-T09).
          ...(parsed.values.trace ? { traceDir: traceDirFor(cwd, parsed.values.db) } : {}),
          ...(parsed.values["update-lockfile"] ? { updateLockfile: true } : {}),
        });

        if (parsed.values.json) {
          out(
            JSON.stringify({
              runId: res.runId,
              flowId: res.flowId,
              ...(res.identity ? { identity: res.identity } : {}),
              status: res.outcome.status,
              ...(res.outcome.status === "completed"
                ? { result: res.outcome.result, resumed: res.outcome.resumed }
                : {}),
              ...(res.outcome.status === "paused"
                ? { step: res.outcome.step, reason: res.outcome.reason, resumed: res.outcome.resumed }
                : {}),
              ...(res.outcome.status === "failed"
                ? { error: res.outcome.error, ...(res.outcome.step ? { step: res.outcome.step } : {}) }
                : {}),
              model_calls: res.summary.model_calls,
              ...(res.tracePath ? { trace: res.tracePath } : {}),
              ...(res.summary.duration_ms !== undefined ? { duration_ms: res.summary.duration_ms } : {}),
              ...(parsed.values.events ? { events: res.events } : {}),
            }),
          );
        } else {
          out(`run_id: ${res.runId}`);
          out(`flow: ${res.flowId}`);
          if (res.identity) out(`project: ${res.identity.project}  environment: ${res.identity.environment}`);
          out(`status: ${res.outcome.status}`);
          out(`model_calls: ${res.summary.model_calls}`);
          if (res.tracePath) out(`trace: ${res.tracePath}`);
          if (res.outcome.status === "completed") {
            out(`result: ${JSON.stringify(res.outcome.result)}`);
          } else if (res.outcome.status === "paused") {
            out(`paused_step: ${res.outcome.step}`);
            out(`reason: ${res.outcome.reason}`);
          } else {
            out(`error: ${res.outcome.error}`);
          }
          if (parsed.values.events) {
            out(formatRunEventsJsonl(res.events));
          }
        }

        if (res.outcome.status === "completed") return 0;
        if (res.outcome.status === "paused") return 2;
        return 1;
      }

      case "runs": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            db: { type: "string" },
            project: { type: "string" },
            env: { type: "string" },
            status: { type: "string" },
            parent: { type: "string" },
            json: { type: "boolean", default: false },
            events: { type: "boolean", default: false },
          },
        });

        const status = parsed.values.status;
        if (status !== undefined && !["running", "completed", "paused", "failed"].includes(status)) {
          err(`--status must be one of running, completed, paused, failed (got "${status}")`);
          return 1;
        }
        const runId = parsed.positionals[0];
        if (runId) {
          const detail = inspectRun(cwd, runId, parsed.values.db);
          if (!detail) {
            err(`Run "${runId}" not found`);
            return 1;
          }
          if (parsed.values.json) {
            out(JSON.stringify(detail));
          } else if (parsed.values.events) {
            out(formatRunEventsJsonl(detail.events));
          } else {
            out(`run_id: ${detail.run.runId}`);
            out(`status: ${detail.run.status}`);
            if (detail.run.identity) {
              const id = detail.run.identity;
              out(`project: ${id.project}  environment: ${id.environment}  flow: ${id.flow.id}@${id.flow.version}`);
              out(`trigger: ${id.trigger.kind}${id.trigger.id ? ` (${id.trigger.id})` : ""}  worker: ${id.worker.id}`);
            }
            out(`model_calls: ${detail.summary.model_calls}`);
            out(`steps: ${detail.steps.length}`);
            for (const step of detail.steps) {
              out(`  [${step.status}] ${step.name} (attempts=${step.attempts})`);
            }
          }
          return 0;
        }

        const entries = listRuns(cwd, parsed.values.db, {
          ...(parsed.values.project !== undefined ? { project: parsed.values.project } : {}),
          ...(parsed.values.env !== undefined ? { environment: parsed.values.env } : {}),
          ...(status !== undefined ? { status: status as "running" | "completed" | "paused" | "failed" } : {}),
          // Child runs of a run (ctx.callFlow, PH1-T37) carry the trigger { kind: "flow", id: <parent run id> }.
          ...(parsed.values.parent !== undefined ? { triggerKind: "flow", triggerId: parsed.values.parent } : {}),
        });
        if (parsed.values.json) {
          out(
            JSON.stringify(
              entries.map((e) => ({
                runId: e.run.runId,
                status: e.run.status,
                ...(e.run.identity ? { identity: e.run.identity } : {}),
                model_calls: e.summary.model_calls,
                updatedAt: e.run.updatedAt,
              })),
            ),
          );
          return 0;
        }

        if (entries.length === 0) {
          out("No runs found.");
          return 0;
        }

        for (const e of entries) {
          const where = e.run.identity ? `${e.run.identity.project}/${e.run.identity.environment}` : "-";
          out(`${e.run.runId}\t${e.run.status}\t${where}\tmodel_calls=${e.summary.model_calls}\t${e.run.updatedAt}`);
        }
        return 0;
      }

      case "dev": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: false,
          options: {
            port: { type: "string", short: "p" },
            host: { type: "string" },
            db: { type: "string" },
          },
        });
        const port = parsed.values.port !== undefined ? Number.parseInt(parsed.values.port, 10) : 4170;
        if (!Number.isFinite(port) || port < 0 || port > 65535) {
          err(`Invalid port: ${parsed.values.port}`);
          return 1;
        }

        const handle = await startDevServer({
          cwd,
          port,
          ...(parsed.values.host !== undefined ? { host: parsed.values.host } : {}),
          ...(parsed.values.db !== undefined ? { dbPath: parsed.values.db } : {}),
        });
        out(`Taskwright dev server listening at ${handle.url}`);
        out(`Journal: ${handle.dbPath}`);

        await new Promise<void>((resolveStop) => {
          const stop = () => {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            resolveStop();
          };
          process.on("SIGINT", stop);
          process.on("SIGTERM", stop);
          if (io.signal) {
            if (io.signal.aborted) {
              stop();
            } else {
              io.signal.addEventListener("abort", stop, { once: true });
            }
          }
        });

        await handle.close();
        return 0;
      }

      default:
        err(`Unknown command: ${command}\n\n${HELP_TEXT.trimEnd()}`);
        return 1;
    }
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
