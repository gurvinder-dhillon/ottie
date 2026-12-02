import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TaskwrightKernel } from "@taskwright/core";
import { createEnvSecretsPlugin } from "@taskwright/secrets-env";
import { createRuntime, journalExecutorPlugin } from "@taskwright/sdk";
import type { Json, RunEvent, RunEventSummary, RunOutcome } from "@taskwright/sdk";
import { loadWorkflowModule, resolveJournalPath } from "../config.js";

export interface RunFlowCommandOptions {
  readonly cwd: string;
  readonly flowFile: string;
  readonly exportName?: string;
  readonly input?: unknown;
  readonly inputFile?: string;
  readonly runId?: string;
  readonly dbPath?: string;
}

export interface RunFlowCommandResult {
  readonly runId: string;
  readonly flowId: string;
  readonly dbPath: string;
  readonly outcome: RunOutcome<Json>;
  readonly summary: RunEventSummary;
  readonly events: RunEvent[];
}

export function generateRunId(): string {
  return `run-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

/**
 * Creates a local kernel wired with the SQLite journal executor and environment secrets.
 */
export async function createLocalKernel(dbPath: string): Promise<TaskwrightKernel> {
  const kernel = new TaskwrightKernel();
  await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
  await kernel.registerPlugin(createEnvSecretsPlugin());
  return kernel;
}

/**
 * Executes a workflow file via `createRuntime({ kernel }).run(flow, input, { runId })`
 * and returns the outcome plus its persisted structured run events and summary.
 */
export async function executeFlow(options: RunFlowCommandOptions): Promise<RunFlowCommandResult> {
  const dbPath = resolveJournalPath(options.cwd, options.dbPath);
  const flow = await loadWorkflowModule(options.cwd, options.flowFile, options.exportName);

  let input: unknown = options.input ?? {};
  if (options.inputFile) {
    const raw = readFileSync(resolve(options.cwd, options.inputFile), "utf8");
    input = JSON.parse(raw) as unknown;
  }

  const runId = options.runId ?? generateRunId();
  const kernel = await createLocalKernel(dbPath);
  try {
    const runtime = createRuntime({ kernel });
    const outcome = await runtime.run(flow, input, { runId });
    const events = await runtime.events(runId);
    const summary = await runtime.eventSummary(runId);
    return {
      runId,
      flowId: flow.id,
      dbPath,
      outcome,
      summary,
      events,
    };
  } finally {
    await kernel.dispose();
  }
}
