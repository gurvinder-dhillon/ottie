// SPDX-License-Identifier: Apache-2.0
// Thin Temporal Activity adapter (ADR-006 §11): derives a deterministic runId from Temporal's
// workflowId + workflowExecution.runId + activityId so retries of the same execution resume the
// same Taskwright journal without repeating side effects, while a new workflow execution with the
// same workflowId gets a fresh Taskwright runId instead of silently replaying an older result.

import type { Json, Runtime, Workflow, z } from "@taskwright/sdk";

/** Minimal subset of `@temporalio/activity`'s `Context.current().info`. */
export interface TemporalActivityInfo {
  readonly workflowExecution: { readonly workflowId: string; readonly runId: string };
  readonly activityId: string;
  readonly attempt?: number;
}

export function createTaskwrightActivity<I extends z.ZodType, O extends Json>(
  flow: Workflow<I, O>,
  opts: {
    readonly runtime: Runtime;
    /** In a Temporal worker, pass `() => Context.current().info` from `@temporalio/activity`. */
    readonly getActivityInfo: () => TemporalActivityInfo;
  },
): (input: z.input<I>) => Promise<O> {
  return async (input: z.input<I>): Promise<O> => {
    const info = opts.getActivityInfo();
    const { workflowId, runId: executionRunId } = info.workflowExecution;
    const triggerId = `${workflowId}/${executionRunId}/${info.activityId}`;
    // Include workflowExecution.runId so retries resume safely, while re-runs with the same workflowId run fresh.
    const runId = `temporal-${workflowId}-${executionRunId}-${info.activityId}`;
    const outcome = await opts.runtime.run(flow, input, {
      runId,
      trigger: { kind: "temporal", id: triggerId },
    });
    if (outcome.status !== "completed") {
      const detail = outcome.status === "failed" ? outcome.error : `run paused (${outcome.reason})`;
      throw new Error(`Taskwright flow "${flow.id}" did not complete: ${detail}`);
    }
    return outcome.result;
  };
}
