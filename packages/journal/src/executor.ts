// SPDX-License-Identifier: Apache-2.0
// The journal as the default `executor` service (ADR-006 §2.9, G-S06). Another executor (Workflow SDK, Temporal,
// DBOS) replaces it with a plugin that declares `replaces: ["executor"]` and passes the ADR-004 contract suite.

import { definePlugin, defineService } from "@taskwright/protocol";
import type {
  DefinedPlugin,
  RunEvent,
  RunEventInput,
  RunEventSummary,
  ServiceImplementation,
  ServiceLookup,
  RunIdentity,
} from "@taskwright/protocol";
import { Journal } from "./journal.js";
import type {
  Json,
  JournalOptions,
  PauseResolution,
  RunFilter,
  RunInfo,
  RunOutcome,
  StepInfo,
  Workflow,
} from "./journal.js";

/** The `executor` service contract. 0.x: it may still change before the public alpha. */
export const EXECUTOR_SERVICE = "executor";
// 0.3.0 (PH1-T37): `listRuns` filters by trigger, and a step body may throw `PauseRequestError` to pause the run.
// 0.4.0 (PH1-T24): `listRuns` adds `since`, `until` and `limit` filters, verified by `runExecutorQueryConformance`.
export const EXECUTOR_CONTRACT_VERSION = "0.4.0";

/** What every executor provides. Workflows are functions, so this service is in-process only. */
export interface ExecutorService {
  /** Runs or resumes `runId`; `identity` is recorded when the run starts and checked when it resumes (ADR-007). */
  run<T extends Json>(
    runId: string,
    workflow: Workflow<T>,
    options?: { readonly identity?: RunIdentity },
  ): Promise<RunOutcome<T>>;
  resolvePause(runId: string, resolution: PauseResolution): Promise<void>;
  getRun(runId: string): Promise<RunInfo | undefined>;
  /** Runs, optionally filtered by project, environment, flow, status, trigger, time range and limit (ADR-007 §2.3). */
  listRuns(filter?: RunFilter): Promise<RunInfo[]>;
  steps(runId: string): Promise<StepInfo[]>;
  recordEvent(runId: string, event: RunEventInput): Promise<RunEvent>;
  events(runId: string): Promise<RunEvent[]>;
  eventSummary(runId: string): Promise<RunEventSummary>;
}

/** Looks up whichever executor is loaded (the journal, or a plugin that replaced it), typed. */
export function getExecutor(services: ServiceLookup): ExecutorService {
  return services.get(EXECUTOR_SERVICE, { contract: `^${EXECUTOR_CONTRACT_VERSION}` }) as unknown as ExecutorService;
}

export interface JournalExecutorOptions extends JournalOptions {
  /** SQLite file for the journal, for example `.taskwright/journal.db`. */
  readonly path: string;
}

/** Creates the in-house journal executor as a plugin. The journal closes when the plugin unloads. */
export function journalExecutorPlugin(options: JournalExecutorOptions): DefinedPlugin {
  const { path, ...journalOptions } = options;
  let journal: Journal | undefined;
  const open = (): Journal => (journal ??= new Journal(path, journalOptions));
  const executor: ExecutorService = {
    run: (runId, workflow, options) => open().run(runId, workflow, options),
    resolvePause: async (runId, resolution) => open().resolvePause(runId, resolution),
    getRun: async (runId) => open().getRun(runId),
    listRuns: async (filter) => open().listRuns(filter),
    steps: async (runId) => open().steps(runId),
    recordEvent: async (runId, event) => open().recordEvent(runId, event),
    events: async (runId) => open().events(runId),
    eventSummary: async (runId) => open().eventSummary(runId),
  };
  return definePlugin({
    id: "journal-executor",
    version: "0.0.0",
    provides: {
      services: [
        defineService(EXECUTOR_SERVICE, EXECUTOR_CONTRACT_VERSION, executor as unknown as ServiceImplementation),
      ],
    },
    setup(ctx) {
      ctx.defer(() => {
        journal?.close();
        journal = undefined;
      });
    },
  });
}
