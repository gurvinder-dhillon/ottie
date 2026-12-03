// SPDX-License-Identifier: Apache-2.0
// Thin Vercel Workflow SDK step adapter (ADR-006 §11): wraps a Taskwright flow inside a `"use step"`
// function and forwards the Workflow SDK run/step id as Taskwright run identity.

import { newRunId } from "@taskwright/sdk";
import type { Json, Runtime, Workflow, z } from "@taskwright/sdk";

/** Minimal step identity metadata (from Vercel Workflow SDK `getStepMetadata()`). */
export interface VercelStepMetadata {
  readonly workflowRunId?: string;
  readonly stepId?: string;
}

export function createTaskwrightStep<I extends z.ZodType, O extends Json>(
  flow: Workflow<I, O>,
  opts: { readonly runtime: Runtime },
): (input: z.input<I>, meta?: VercelStepMetadata) => Promise<O> {
  return async (input: z.input<I>, meta?: VercelStepMetadata): Promise<O> => {
    const triggerId =
      meta?.workflowRunId && meta?.stepId
        ? `${meta.workflowRunId}/${meta.stepId}`
        : (meta?.workflowRunId ?? meta?.stepId);
    const runId =
      meta?.workflowRunId && meta?.stepId ? `vercel-${meta.workflowRunId}-${meta.stepId}` : newRunId();
    const outcome = await opts.runtime.run(flow, input, {
      runId,
      trigger: { kind: "vercel-workflow", ...(triggerId !== undefined ? { id: triggerId } : {}) },
    });
    if (outcome.status !== "completed") {
      const detail = outcome.status === "failed" ? outcome.error : `run paused (${outcome.reason})`;
      throw new Error(`Taskwright flow "${flow.id}" did not complete: ${detail}`);
    }
    return outcome.result;
  };
}
