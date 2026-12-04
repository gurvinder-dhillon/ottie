import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { TaskwrightKernel } from "@taskwright/core";
import { getExecutor } from "@taskwright/journal";
import { createRuntime, journalExecutorPlugin, newRunId } from "@taskwright/sdk";
import type { Json, RunEvent, RunEventSummary, RunIdentity, RunOutcome } from "@taskwright/sdk";
import {
  loadWorkflowModule,
  modelCallBudgetSetting,
  resolveEnvironmentProfile,
  resolveJournalPath,
} from "../config.js";
import { safeName } from "@taskwright/trace";
import { loadConfiguredPlugins } from "../plugins.js";

export interface RunFlowCommandOptions {
  readonly cwd: string;
  readonly flowFile: string;
  readonly exportName?: string;
  readonly input?: unknown;
  readonly inputFile?: string;
  readonly runId?: string;
  readonly dbPath?: string;
  /** Environment recorded on the run (default: the config's `environment`, or `dev`). */
  readonly environment?: string;
  /** Write a trace bundle into this folder (PH1-T09). */
  readonly traceDir?: string;
  /**
   * Record fingerprints and write accepted heals to the flow's lockfile (local development, ADR-005 §7). Without it
   * the lockfile is only read: heals are used and recorded in the run's events, never written.
   */
  readonly updateLockfile?: boolean;
}

export interface RunFlowCommandResult {
  readonly runId: string;
  readonly flowId: string;
  readonly dbPath: string;
  readonly outcome: RunOutcome<Json>;
  readonly summary: RunEventSummary;
  readonly events: RunEvent[];
  readonly identity?: RunIdentity;
  /** The run's trace bundle, when tracing was on. */
  readonly tracePath?: string;
}

/** A new run id, unique across machines (`newRunId` from the protocol). */
export function generateRunId(): string {
  return newRunId();
}

/**
 * Creates a local kernel wired with the SQLite journal executor and all plugins
 * configured in `taskwright.config.json` for `environment` (defaulting to
 * environment secrets when omitted).
 */
export async function createLocalKernel(
  dbPath: string,
  cwd: string = process.cwd(),
  environment?: string,
): Promise<TaskwrightKernel> {
  const kernel = new TaskwrightKernel();
  try {
    await kernel.registerPlugin(journalExecutorPlugin({ path: dbPath }));
    const profile = resolveEnvironmentProfile(cwd, environment);
    await loadConfiguredPlugins(kernel, cwd, profile.plugins);
    return kernel;
  } catch (error) {
    await kernel.dispose();
    throw error;
  }
}

/**
 * Executes a workflow file via `createRuntime({ kernel }).run(flow, input, { runId })`
 * and returns the outcome plus its persisted structured run events and summary.
 */
export async function executeFlow(options: RunFlowCommandOptions): Promise<RunFlowCommandResult> {
  const profile = resolveEnvironmentProfile(options.cwd, options.environment);
  const dbPath = resolveJournalPath(options.cwd, options.dbPath, options.environment);
  const flow = await loadWorkflowModule(options.cwd, options.flowFile, options.exportName);

  let input: unknown = options.input ?? {};
  if (options.inputFile) {
    const raw = readFileSync(resolve(options.cwd, options.inputFile), "utf8");
    input = JSON.parse(raw) as unknown;
  }

  const runId = options.runId ?? generateRunId();
  const budget = modelCallBudgetSetting(profile.settings);
  const kernel = await createLocalKernel(dbPath, options.cwd, options.environment);
  try {
    const runtime = createRuntime({
      kernel,
      project: profile.project,
      environment: profile.environment,
      ...(budget !== undefined ? { modelCallBudget: budget } : {}),
      ...(options.traceDir ? { trace: { dir: options.traceDir, root: options.cwd } } : {}),
    });
    const outcome = await runtime.run(flow, input, {
      runId,
      trigger: { kind: "cli" },
      // The flow's lockfile sits next to it (ADR-005 §2.1); healing reads it, and only --update-lockfile writes it.
      lockfile: {
        flowPath: resolve(options.cwd, options.flowFile),
        environment: profile.environment,
        ...(options.updateLockfile ? { update: true } : {}),
      },
    });
    const events = await runtime.events(runId);
    const summary = await runtime.eventSummary(runId);
    const identity = (await getExecutor(kernel.services).getRun(runId))?.identity;
    return {
      runId,
      flowId: flow.id,
      dbPath,
      outcome,
      summary,
      events,
      ...(identity ? { identity } : {}),
      ...(options.traceDir ? { tracePath: join(options.traceDir, safeName(runId)) } : {}),
    };
  } finally {
    await kernel.dispose();
  }
}

/** Where `taskwright run --trace` writes trace bundles: a `traces` folder next to the journal. */
export function traceDirFor(cwd: string, dbPath?: string): string {
  return join(dirname(resolveJournalPath(cwd, dbPath)), "traces");
}
