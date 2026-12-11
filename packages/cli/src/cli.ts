import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { formatRunEventsJsonl } from "@ottie-ai/protocol";
import type { Json } from "@ottie-ai/journal";
import { startDevServer } from "./commands/dev.js";
import { initProject } from "./commands/init.js";
import { createLocalKernel, executeFlow, traceDirFor } from "./commands/run.js";
import {
  formatEventsCsv,
  formatRunsCsv,
  formatStepsCsv,
  inspectRun,
  listRunDetails,
  listRuns,
} from "./commands/runs.js";
import { applyHeals, diagnoseRun, resolvePausedRun, runInput } from "./commands/fix.js";
import { runFlowSnapshotTest, runVitestTarget } from "./commands/test.js";
import { runKernelServer } from "./commands/kernel.js";
import { formatDoctor, machineProbes, runDoctor } from "./commands/doctor.js";
import { tmpdir } from "node:os";
import { safeName, writeTraceViewer } from "@ottie-ai/trace";
import { cliVersion } from "./version.js";
import { SESSION_DAEMON_COMMAND, callSession, runSessionDaemon } from "./authoring/daemon.js";
import type { SessionResponse, SessionStatus } from "./authoring/daemon.js";
import { READ_PROPERTIES, TRY_ACTIONS } from "./authoring/session.js";
import type { ReadProperty, SnapshotOutput, TryAction, TryStepOutput } from "./authoring/session.js";

export interface CliIo {
  readonly cwd?: string;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  /** Optional signal to stop `dev` in tests. */
  readonly signal?: AbortSignal;
}

const HELP_TEXT = `ottie — local CLI for Ottie automations

Usage:
  ottie init [dir] [--force]
  ottie run <flow-file> [--input <json> | --input-file <path>] [--run-id <id>] [--env <name>] [--export <name>] [--db <path>] [--trace] [--update-lockfile] [--json] [--events]
  ottie runs [run-id] [--project <name>] [--env <name>] [--flow <id>] [--status <status>] [--parent <run-id>] [--since <iso>] [--until <iso>] [--limit <n>] [--db <path>] [--json | --csv] [--steps | --events]
  ottie trace <run-id> [--open] [--db <path>]
  ottie kernel --stdio [--db <path>] [--library]   (SDK clients in other languages: JSON-RPC on stdin/stdout)
  ottie fix <run-id> [--flow <file>] [--apply-heals] [--retry] [--confirm-not-done | --confirm-done <json>] [--db <path>] [--json]
  ottie test <flow-file> --snapshot <path> [--input <json> | --input-file <path>] [--export <name>] [--expect <json>] [--json]
  ottie test [test-file-or-dir ...] [--json]
  ottie doctor [--json] [--offline]   (checks Node.js and its security releases, drivers, browsers, permissions
                                           and the Python SDK; --offline skips the one network check)
  ottie dev [--port <port>] [--host <host>] [--env <name>] [--db <path>]
  ottie snapshot [--url <url> | --app <app|java:<jar>> [--app-name <name>] | --target <id>] [--skeleton] [--root-ref <ref>]
       [--max-depth <n>] [--max-nodes <n>] [--json]   (look at an allow-listed page or app: authoring.allowOrigins
       and authoring.allowApps in ottie.config.json; the page stays open for the next command)
  ottie try [target] --action <action> (--ref <ref> | --selector <selector>) [--value <text> | --secret <name>]
       [--key <key>] [--checked <true|false>] [--property <text|value|name|checked>] [--timeout <ms>] [--json]
       (try one step, not journaled; never click a control that submits, saves, sends, pays or deletes)
  ottie close [--json]   (close the pages and apps the session opened)
`;

/** The usage lines of one command, from HELP_TEXT, so `ottie <command> --help` and usage errors never drift (#222). */
export function commandUsage(command: string): string {
  const lines = HELP_TEXT.split("\n");
  const picked: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.startsWith(`  ottie ${command} `) && line !== `  ottie ${command}`) continue;
    picked.push(line.trim());
    while ((lines[i + 1] ?? "").startsWith("     ")) picked.push((lines[++i] ?? "").trim());
  }
  return picked.length > 0 ? `Usage:\n  ${picked.join("\n  ")}` : HELP_TEXT.trimEnd();
}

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
    out(cliVersion()); // was hardcoded to 0.0.0 (#222)
    return 0;
  }

  if (command === SESSION_DAEMON_COMMAND) {
    // The background session behind `ottie snapshot` and `ottie try`, started by them (#225).
    await runSessionDaemon({ cwd });
    process.exit(0);
  }

  if (rest.includes("--help") || rest.includes("-h")) {
    out(commandUsage(command));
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
        out(`Initialized Ottie project in ${result.dir}`);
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
          err(commandUsage("run"));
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
          // Trace bundles live next to the journal: .ottie/traces/<run id>/ (PH1-T09).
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

      case "doctor": {
        const parsed = parseArgs({
          args: rest,
          options: { json: { type: "boolean", default: false }, offline: { type: "boolean", default: false } },
        });
        const checks = await runDoctor(
          machineProbes(
            cwd,
            async () => {
              // A scratch journal: doctor never writes to the project.
              const dir = mkdtempSync(join(tmpdir(), "ottie-doctor-"));
              try {
                const kernel = await createLocalKernel(join(dir, "doctor.db"), cwd);
                try {
                  return kernel.router.list().map((driver) => driver.id);
                } finally {
                  await kernel.dispose();
                }
              } finally {
                rmSync(dir, { recursive: true, force: true });
              }
            },
            { offline: parsed.values.offline },
          ),
        );
        if (parsed.values.json) out(JSON.stringify({ ok: !checks.some((c) => c.status === "fail"), checks }, null, 2));
        else for (const line of formatDoctor(checks)) out(line);
        return checks.some((c) => c.status === "fail") ? 1 : 0;
      }

      case "kernel": {
        const parsed = parseArgs({
          args: rest,
          options: {
            stdio: { type: "boolean", default: false },
            db: { type: "string" },
            library: { type: "boolean", default: false },
          },
        });
        if (!parsed.values.stdio) {
          err(commandUsage("kernel"));
          return 1;
        }
        // stdout carries protocol messages only: anything else (plugins included) logs to stderr.
        console.log = console.error;
        console.info = console.error;
        await runKernelServer({
          cwd,
          input: process.stdin,
          output: process.stdout,
          ...(parsed.values.db !== undefined ? { dbPath: parsed.values.db } : {}),
          ...(parsed.values.library ? { library: true } : {}),
        });
        return 0;
      }

      case "trace": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { db: { type: "string" }, open: { type: "boolean", default: false } },
        });
        const runId = parsed.positionals[0];
        if (!runId) {
          err(commandUsage("trace"));
          return 1;
        }
        const dir = join(traceDirFor(cwd, parsed.values.db), safeName(runId));
        if (!existsSync(join(dir, "manifest.json"))) {
          err(`No trace bundle for run "${runId}" in ${dir}: run it with \`ottie run --trace\`.`);
          return 1;
        }
        const viewer = writeTraceViewer(dir);
        out(`trace: ${viewer}`);
        if (parsed.values.open) openInBrowser(viewer);
        return 0;
      }

      case "fix": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            flow: { type: "string" },
            db: { type: "string" },
            "apply-heals": { type: "boolean", default: false },
            retry: { type: "boolean", default: false },
            "confirm-not-done": { type: "boolean", default: false },
            "confirm-done": { type: "string" },
            json: { type: "boolean", default: false },
          },
        });
        const runId = parsed.positionals[0];
        if (!runId) {
          err(commandUsage("fix"));
          return 1;
        }
        const confirmDone = parsed.values["confirm-done"];
        if (parsed.values["confirm-not-done"] && confirmDone !== undefined) {
          err("--confirm-not-done and --confirm-done contradict each other: pick what the person found");
          return 1;
        }
        const flowFile = parsed.values.flow;
        const db = parsed.values.db !== undefined ? { dbPath: parsed.values.db } : {};
        if ((parsed.values["apply-heals"] || parsed.values.retry) && !flowFile) {
          err("--apply-heals and --retry need --flow <file>: the flow the run used");
          return 1;
        }

        if (parsed.values["apply-heals"] && flowFile) {
          const written = applyHeals({ cwd, runId, flowFile, ...db });
          if (parsed.values.json) out(JSON.stringify(written));
          else {
            out(`lockfile: ${written.path}`);
            for (const key of written.applied) out(`  healed: ${key}`);
            out("Review the change with git diff before committing it.");
          }
          return 0;
        }

        // A paused run, resolved after a person checked the target system (ADR-004); --retry then continues it.
        if (parsed.values["confirm-not-done"] || confirmDone !== undefined) {
          let done: Json = null;
          if (confirmDone !== undefined) {
            try {
              done = JSON.parse(confirmDone) as Json;
            } catch {
              err(`--confirm-done needs the step's result as JSON (got ${confirmDone})`);
              return 1;
            }
          }
          const { step } = resolvePausedRun({
            cwd,
            runId,
            ...db,
            resolution: confirmDone !== undefined ? { done } : "not-done",
          });
          const note =
            confirmDone !== undefined
              ? `step "${step}" recorded as done; it will not run again`
              : `step "${step}" may run again`;
          if (parsed.values.json && !parsed.values.retry)
            out(JSON.stringify({ runId, step, resolved: confirmDone !== undefined ? "done" : "not-done" }));
          else if (!parsed.values.json) out(`resolved: ${note}`);
          if (!parsed.values.retry) return 0;
        }

        if (parsed.values.retry && flowFile) {
          // Same run id and input: completed steps replay, the failed step runs again with the patched code.
          const res = await executeFlow({
            cwd,
            flowFile,
            input: runInput(cwd, runId, parsed.values.db),
            runId,
            ...db,
            traceDir: traceDirFor(cwd, parsed.values.db),
          });
          if (parsed.values.json) {
            out(
              JSON.stringify({
                runId,
                status: res.outcome.status,
                ...(res.outcome.status === "completed" ? { result: res.outcome.result } : {}),
                ...(res.outcome.status === "failed" ? { error: res.outcome.error } : {}),
              }),
            );
          } else {
            out(`run_id: ${runId}`);
            out(`status: ${res.outcome.status}`);
            if (res.outcome.status === "failed") out(`error: ${res.outcome.error}`);
          }
          return res.outcome.status === "completed" ? 0 : res.outcome.status === "paused" ? 2 : 1;
        }

        const diagnosis = diagnoseRun({ cwd, runId, ...(flowFile ? { flowFile } : {}), ...db });
        if (parsed.values.json) {
          out(JSON.stringify(diagnosis));
          return 0;
        }
        out(`run_id: ${diagnosis.runId}`);
        out(`status: ${diagnosis.status}`);
        if (diagnosis.step) out(`step: ${diagnosis.step}`);
        if (diagnosis.error) out(`error: ${diagnosis.error}`);
        const action = diagnosis.failedAction;
        if (action) {
          out(
            `failed: ${action.action ?? "action"} on ${action.selector ?? "?"}${action.location ? ` at ${action.location}` : ""}`,
          );
        }
        if (diagnosis.trace?.screen) out(`screen: ${join(diagnosis.trace.dir, diagnosis.trace.screen)}`);
        if (diagnosis.candidates.length > 0) {
          out("candidates:");
          for (const c of diagnosis.candidates) {
            const score = c.score !== undefined ? ` score ${c.score}` : "";
            out(`  ${c.selector}  (${c.strategy}${score}${c.healable ? ", healable" : ""})`);
          }
        }
        for (const hint of diagnosis.hints) out(`hint: ${hint}`);
        return 0;
      }

      case "runs": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            db: { type: "string" },
            project: { type: "string" },
            env: { type: "string" },
            flow: { type: "string" },
            status: { type: "string" },
            parent: { type: "string" },
            since: { type: "string" },
            until: { type: "string" },
            limit: { type: "string" },
            json: { type: "boolean", default: false },
            csv: { type: "boolean", default: false },
            steps: { type: "boolean", default: false },
            events: { type: "boolean", default: false },
          },
        });

        if (parsed.values.json && parsed.values.csv) {
          err("--json and --csv cannot be used together");
          return 1;
        }
        if (parsed.values.steps && parsed.values.events) {
          err("--steps and --events cannot be used together");
          return 1;
        }

        const status = parsed.values.status;
        if (status !== undefined && !["running", "completed", "paused", "failed"].includes(status)) {
          err(`--status must be one of running, completed, paused, failed (got "${status}")`);
          return 1;
        }

        let limit: number | undefined;
        if (parsed.values.limit !== undefined) {
          if (!/^\d+$/.test(parsed.values.limit)) {
            err(`--limit must be a non-negative integer (got "${parsed.values.limit}")`);
            return 1;
          }
          limit = Number.parseInt(parsed.values.limit, 10);
        }

        const runId = parsed.positionals[0];
        if (runId) {
          const detail = inspectRun(cwd, runId, parsed.values.db);
          if (!detail) {
            err(`Run "${runId}" not found`);
            return 1;
          }
          if (parsed.values.csv) {
            if (parsed.values.steps) {
              out(formatStepsCsv([detail]));
            } else if (parsed.values.events) {
              out(formatEventsCsv([detail]));
            } else {
              out(formatRunsCsv([{ run: detail.run, summary: detail.summary }]));
            }
          } else if (parsed.values.json) {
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

        const filter = {
          ...(parsed.values.project !== undefined ? { project: parsed.values.project } : {}),
          ...(parsed.values.env !== undefined ? { environment: parsed.values.env } : {}),
          ...(parsed.values.flow !== undefined ? { flowId: parsed.values.flow } : {}),
          ...(status !== undefined ? { status: status as "running" | "completed" | "paused" | "failed" } : {}),
          // Child runs of a run (ctx.callFlow, PH1-T37) carry the trigger { kind: "flow", id: <parent run id> }.
          ...(parsed.values.parent !== undefined ? { triggerKind: "flow", triggerId: parsed.values.parent } : {}),
          ...(parsed.values.since !== undefined ? { since: parsed.values.since } : {}),
          ...(parsed.values.until !== undefined ? { until: parsed.values.until } : {}),
          ...(limit !== undefined ? { limit } : {}),
        };

        if (parsed.values.csv) {
          if (parsed.values.steps) {
            out(formatStepsCsv(listRunDetails(cwd, parsed.values.db, filter)));
          } else if (parsed.values.events) {
            out(formatEventsCsv(listRunDetails(cwd, parsed.values.db, filter)));
          } else {
            out(formatRunsCsv(listRuns(cwd, parsed.values.db, filter)));
          }
          return 0;
        }

        if (parsed.values.events && !parsed.values.json) {
          const details = listRunDetails(cwd, parsed.values.db, filter);
          out(formatRunEventsJsonl(details.flatMap((d) => d.events)));
          return 0;
        }

        const entries = listRuns(cwd, parsed.values.db, filter);
        if (parsed.values.json) {
          out(
            JSON.stringify(
              entries.map((e) => ({
                runId: e.run.runId,
                status: e.run.status,
                ...(e.run.identity ? { identity: e.run.identity } : {}),
                model_calls: e.summary.model_calls,
                ...(e.summary.cost_usd !== undefined ? { cost_usd: e.summary.cost_usd } : {}),
                ...(e.summary.duration_ms !== undefined ? { duration_ms: e.summary.duration_ms } : {}),
                createdAt: e.run.createdAt,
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
            env: { type: "string" },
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
          ...(parsed.values.env !== undefined ? { environment: parsed.values.env } : {}),
          ...(parsed.values.db !== undefined ? { dbPath: parsed.values.db } : {}),
        });
        out(`Ottie dev server listening at ${handle.url}`);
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

      case "test": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            snapshot: { type: "string", short: "s" },
            input: { type: "string", short: "i" },
            "input-file": { type: "string" },
            export: { type: "string" },
            expect: { type: "string" },
            json: { type: "boolean", default: false },
          },
        });

        if (parsed.values.snapshot !== undefined) {
          const flowFile = parsed.positionals[0];
          if (!flowFile) {
            err(commandUsage("test"));
            return 1;
          }
          const input = parsed.values.input !== undefined ? (JSON.parse(parsed.values.input) as unknown) : {};
          const expectedResult =
            parsed.values.expect !== undefined ? (JSON.parse(parsed.values.expect) as unknown) : undefined;
          const res = await runFlowSnapshotTest({
            cwd,
            flowFile,
            snapshotPath: parsed.values.snapshot,
            input,
            ...(parsed.values["input-file"] !== undefined ? { inputFile: parsed.values["input-file"] } : {}),
            ...(parsed.values.export !== undefined ? { exportName: parsed.values.export } : {}),
            ...(expectedResult !== undefined ? { expectedResult } : {}),
          });
          if (parsed.values.json) {
            out(JSON.stringify(res));
          } else {
            out(
              `${res.ok ? "PASS" : "FAIL"} ${res.flowId} (${res.durationMs}ms, actions=${res.actionCount}, model_calls=${res.modelCalls})`,
            );
            if (res.result !== undefined) out(`  result: ${JSON.stringify(res.result)}`);
            if (res.error) err(`  error: ${res.error}`);
          }
          return res.ok ? 0 : 1;
        }

        const suiteRes = runVitestTarget(cwd, parsed.positionals);
        if (parsed.values.json) {
          out(JSON.stringify(suiteRes));
        } else if (suiteRes.ok) {
          out(suiteRes.output.trimEnd());
        } else {
          err(suiteRes.output.trimEnd());
        }
        return suiteRes.ok ? 0 : 1;
      }

      case "snapshot": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: false,
          options: {
            url: { type: "string" },
            app: { type: "string" },
            "app-name": { type: "string" },
            target: { type: "string" },
            skeleton: { type: "boolean", default: false },
            "root-ref": { type: "string" },
            "max-depth": { type: "string" },
            "max-nodes": { type: "string" },
            json: { type: "boolean", default: false },
          },
        });
        const v = parsed.values;
        if (v.url !== undefined && v.app !== undefined) {
          err("--url and --app cannot be used together: one target at a time");
          return 1;
        }
        const maxDepth = v["max-depth"] !== undefined ? nonNegativeInt("--max-depth", v["max-depth"]) : undefined;
        const maxNodes = v["max-nodes"] !== undefined ? nonNegativeInt("--max-nodes", v["max-nodes"]) : undefined;
        const response = await callSession(cwd, "snapshot", {
          ...(v.url !== undefined ? { url: v.url } : {}),
          ...(v.app !== undefined ? { app: v.app } : {}),
          ...(v["app-name"] !== undefined ? { appName: v["app-name"] } : {}),
          ...(v.target !== undefined ? { targetId: v.target } : {}),
          ...(v.skeleton ? { skeleton: true } : {}),
          ...(v["root-ref"] !== undefined ? { rootRef: v["root-ref"] } : {}),
          ...(maxDepth !== undefined ? { maxDepth } : {}),
          ...(maxNodes !== undefined && maxNodes > 0 ? { maxNodes } : {}),
        });
        if (!response.ok) return sessionError(response, v.json, out, err);
        const snap = response.result as SnapshotOutput;
        if (v.json) out(JSON.stringify(snap));
        else out(snap.snapshot);
        return 0;
      }

      case "try": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            action: { type: "string", short: "a" },
            ref: { type: "string" },
            selector: { type: "string" },
            value: { type: "string" },
            secret: { type: "string" },
            key: { type: "string" },
            checked: { type: "string" },
            property: { type: "string" },
            timeout: { type: "string" },
            json: { type: "boolean", default: false },
          },
        });
        const v = parsed.values;
        const action = v.action;
        if (!action || (!v.ref && !v.selector) || parsed.positionals.length > 1) {
          err(commandUsage("try"));
          return 1;
        }
        if (!(TRY_ACTIONS as readonly string[]).includes(action)) {
          err(`--action must be one of ${TRY_ACTIONS.join(", ")} (got "${action}")`);
          return 1;
        }
        if (v.ref !== undefined && v.selector !== undefined) {
          err("--ref and --selector cannot be used together");
          return 1;
        }
        if (v.value !== undefined && v.secret !== undefined) {
          err("--value and --secret cannot be used together");
          return 1;
        }
        if (v.checked !== undefined && v.checked !== "true" && v.checked !== "false") {
          err(`--checked must be true or false (got "${v.checked}")`);
          return 1;
        }
        if (v.property !== undefined && !(READ_PROPERTIES as readonly string[]).includes(v.property)) {
          err(`--property must be one of ${READ_PROPERTIES.join(", ")} (got "${v.property}")`);
          return 1;
        }
        const timeoutMs = v.timeout !== undefined ? nonNegativeInt("--timeout", v.timeout) : undefined;
        const target = parsed.positionals[0];
        const response = await callSession(cwd, "try", {
          ...(target !== undefined ? { targetId: target } : {}),
          action: action as TryAction,
          ...(v.ref !== undefined ? { ref: v.ref } : {}),
          ...(v.selector !== undefined ? { selector: v.selector } : {}),
          ...(v.value !== undefined ? { value: v.value } : {}),
          // A secret is passed by name: only the driver sees its value (Threat Model T1).
          ...(v.secret !== undefined ? { value: { $secret: v.secret } } : {}),
          ...(v.key !== undefined ? { key: v.key } : {}),
          ...(v.checked !== undefined ? { checked: v.checked === "true" } : {}),
          ...(v.property !== undefined ? { property: v.property as ReadProperty } : {}),
          ...(timeoutMs !== undefined && timeoutMs > 0 ? { timeoutMs } : {}),
        });
        if (!response.ok) return sessionError(response, v.json, out, err);
        const tried = response.result as TryStepOutput;
        if (v.json) out(JSON.stringify(tried));
        else {
          out(`ok: ${tried.ok}`);
          out(`target: ${tried.targetId}`);
          out(`action: ${tried.action} (not journaled)`);
          if (tried.value !== undefined) out(`value: ${JSON.stringify(tried.value)}`);
          if (tried.error) out(`error: ${tried.error.code ? `${tried.error.code}: ` : ""}${tried.error.message}`);
        }
        return tried.ok ? 0 : 1;
      }

      case "close": {
        const parsed = parseArgs({ args: rest, options: { json: { type: "boolean", default: false } } });
        const response = await callSession(cwd, "close");
        const closed = response.ok ? (response.result as { targets?: SessionStatus["targets"] }) : undefined;
        if (parsed.values.json) out(JSON.stringify(closed ? { closed: true, ...closed } : { closed: false }));
        else if (closed) {
          const count = (closed.targets?.web.length ?? 0) + (closed.targets?.desktop.length ?? 0);
          out(`Closed the Ottie session (${count} page${count === 1 ? "" : "s"} or app${count === 1 ? "" : "s"}).`);
        } else out("No Ottie session is running.");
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

function nonNegativeInt(flag: string, raw: string): number {
  if (!/^\d+$/.test(raw)) throw new Error(`${flag} must be a non-negative integer (got "${raw}")`);
  return Number.parseInt(raw, 10);
}

/** A refused or failed session request: the reason on stderr, or as JSON on stdout with --json. Exit code 1. */
function sessionError(
  response: Extract<SessionResponse, { ok: false }>,
  json: boolean | undefined,
  out: (line: string) => void,
  err: (line: string) => void,
): number {
  if (json) out(JSON.stringify({ error: response.error, ...(response.code ? { code: response.code } : {}) }));
  else err(response.code ? `${response.code}: ${response.error}` : response.error);
  return 1;
}

/** Opens a local file in the default browser, without a shell (the path is data, never a command). */
function openInBrowser(path: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  spawn(command, [path], { stdio: "ignore", detached: true }).unref();
}
