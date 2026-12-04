import { z } from "zod";

/**
 * Compact, agent-legible event types emitted across a workflow run.
 * Forms the foundation for traces and for proving zero model calls (`model_calls == 0`).
 */
export const RunEventTypeSchema = z.enum([
  "run.started",
  "run.completed",
  "run.paused",
  "run.failed",
  "step.started",
  "step.completed",
  "step.replayed",
  "step.paused",
  "step.failed",
  "action.completed",
  "action.failed",
  "model.called",
  /** An AI step's model call failed (provider error, timeout); not counted in `model_calls` (PH1-T17). */
  "model.failed",
  /** Healing (PH1-T03): a broken selector was matched through its lockfile fingerprint. */
  "action.healed",
  /** The heal's step passed its postCondition: the heal counts (ADR-005 §7). */
  "heal.accepted",
  /** The heal's step failed or its postCondition was false: the heal does not count. */
  "heal.rejected",
  /** A heal was possible but not used, e.g. the step declares no postCondition. */
  "heal.skipped",
]);

export type RunEventType = z.infer<typeof RunEventTypeSchema>;

/**
 * Input payload accepted when recording a new event for a run.
 * The journal fills in `seq`, `run_id`, `ts`, and the cumulative `model_calls` counter.
 */
export const RunEventInputSchema = z.object({
  type: RunEventTypeSchema,
  step: z.string().min(1).optional(),
  attempt: z.number().int().positive().optional(),
  resumed: z.boolean().optional(),
  duration_ms: z.number().finite().nonnegative().optional(),
  target_id: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  error_code: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  /** Where in the flow's source the action was called, as `file:line:column` (PH1-T09). */
  location: z.string().min(1).optional(),
  /** Healing: the lockfile key (`<step> / <target>`) and the fingerprint strategy that matched. */
  lock_key: z.string().min(1).optional(),
  heal_strategy: z.string().min(1).optional(),
  /** Similarity of a structural-diff heal (rung 2), 0..1. */
  heal_score: z.number().min(0).max(1).optional(),
  /** Model usage and cost on `model.called` events, summed in the run summary and the trace bundle (PH1-T09). */
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cost_usd: z.number().finite().nonnegative().optional(),
});

export type RunEventInput = z.infer<typeof RunEventInputSchema>;

/**
 * Persisted structured run event (compact JSON, snake_case for cross-language & CLI legibility).
 * Every event carries the cumulative `model_calls` count for the run up to that point.
 */
export const RunEventSchema = RunEventInputSchema.extend({
  seq: z.number().int().positive(),
  run_id: z.string().min(1),
  ts: z.string().min(1),
  model_calls: z.number().int().nonnegative(),
  /** Run identity (ADR-007 §2.4), so an exported event stream is self-describing. Absent on events written before PH0-T23. */
  project: z.string().min(1).optional(),
  environment: z.string().min(1).optional(),
  flow_id: z.string().min(1).optional(),
});

export type RunEvent = z.infer<typeof RunEventSchema>;

/**
 * Compact per-run summary derived from a run's event stream.
 * Exit tests assert `summary.model_calls === 0` to prove deterministic execution.
 */
export const RunEventSummarySchema = z.object({
  run_id: z.string().min(1),
  status: z.enum(["running", "completed", "paused", "failed", "unknown"]),
  event_count: z.number().int().nonnegative(),
  steps_started: z.number().int().nonnegative(),
  steps_completed: z.number().int().nonnegative(),
  steps_replayed: z.number().int().nonnegative(),
  steps_failed: z.number().int().nonnegative(),
  actions_completed: z.number().int().nonnegative(),
  actions_failed: z.number().int().nonnegative(),
  model_calls: z.number().int().nonnegative(),
  /** Sum of `cost_usd` over the run's `model.called` events; absent when no event reported a cost. */
  cost_usd: z.number().finite().nonnegative().optional(),
  duration_ms: z.number().finite().nonnegative().optional(),
  last_error: z.string().min(1).optional(),
});

export type RunEventSummary = z.infer<typeof RunEventSummarySchema>;

/**
 * Aggregates a sequence of `RunEvent` records for a run into a compact `RunEventSummary`.
 */
export function summarizeRunEvents(events: readonly RunEvent[], runId?: string): RunEventSummary {
  const resolvedRunId = events[0]?.run_id ?? runId ?? "unknown";
  let status: RunEventSummary["status"] = "unknown";
  let stepsStarted = 0;
  let stepsCompleted = 0;
  let stepsReplayed = 0;
  let stepsFailed = 0;
  let actionsCompleted = 0;
  let actionsFailed = 0;
  let modelCalls = 0;
  let costUsd: number | undefined;
  let durationMs: number | undefined;
  let lastError: string | undefined;

  for (const ev of events) {
    if (ev.model_calls > modelCalls) {
      modelCalls = ev.model_calls;
    }
    switch (ev.type) {
      case "run.started":
        status = "running";
        break;
      case "run.completed":
        status = "completed";
        if (ev.duration_ms !== undefined) durationMs = ev.duration_ms;
        break;
      case "run.paused":
        status = "paused";
        if (ev.duration_ms !== undefined) durationMs = ev.duration_ms;
        if (ev.error) lastError = ev.error;
        break;
      case "run.failed":
        status = "failed";
        if (ev.duration_ms !== undefined) durationMs = ev.duration_ms;
        if (ev.error) lastError = ev.error;
        break;
      case "step.started":
        stepsStarted += 1;
        break;
      case "step.completed":
        stepsCompleted += 1;
        break;
      case "step.replayed":
        stepsReplayed += 1;
        break;
      case "step.failed":
        stepsFailed += 1;
        if (ev.error) lastError = ev.error;
        break;
      case "step.paused":
        if (ev.error) lastError = ev.error;
        break;
      case "action.completed":
        actionsCompleted += 1;
        break;
      case "action.failed":
        actionsFailed += 1;
        if (ev.error) lastError = ev.error;
        break;
      case "action.healed":
      case "heal.accepted":
      case "heal.rejected":
      case "heal.skipped":
        break;
      case "model.called":
        if (ev.cost_usd !== undefined) costUsd = (costUsd ?? 0) + ev.cost_usd;
        break;
    }
  }

  return {
    run_id: resolvedRunId,
    status,
    event_count: events.length,
    steps_started: stepsStarted,
    steps_completed: stepsCompleted,
    steps_replayed: stepsReplayed,
    steps_failed: stepsFailed,
    actions_completed: actionsCompleted,
    actions_failed: actionsFailed,
    model_calls: modelCalls,
    ...(costUsd !== undefined ? { cost_usd: Number(costUsd.toFixed(6)) } : {}),
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    ...(lastError !== undefined ? { last_error: lastError } : {}),
  };
}

/**
 * Formats a run's events as compact newline-delimited JSON (NDJSON / JSONL).
 */
export function formatRunEventsJsonl(events: readonly RunEvent[]): string {
  return events.map((ev) => JSON.stringify(ev)).join("\n");
}
