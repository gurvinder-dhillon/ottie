// SPDX-License-Identifier: Apache-2.0
// Thin Google ADK FunctionTool adapter (ADR-006 §11): exposes any Taskwright flow as a typed ADK tool
// and forwards the ADK session id as run identity (trigger: { kind: "google-adk", id }).

import { newRunId } from "@taskwright/sdk";
import type { Json, Runtime, Workflow, z } from "@taskwright/sdk";

/** Minimal subset of Google ADK's ToolContext passed to FunctionTool.execute. */
export interface AdkToolContext {
  readonly invocationId?: string;
  readonly sessionId?: string;
  readonly invocationContext?: { readonly session?: { readonly id?: string } };
}

/** Shape compatible with Google ADK's `FunctionTool` (TypeScript `@google/adk`). */
export interface AdkFunctionTool<TInput, TOutput> {
  readonly name: string;
  readonly description: string;
  execute(args: TInput, context?: AdkToolContext): Promise<TOutput>;
}

export function taskwrightTool<I extends z.ZodType, O extends Json>(
  flow: Workflow<I, O>,
  opts: { readonly runtime: Runtime; readonly name?: string },
): AdkFunctionTool<z.input<I>, O> {
  return {
    name: opts.name ?? flow.id.replace(/[^a-z0-9_]/gi, "_"),
    description: flow.description ?? `Run Taskwright workflow ${flow.id}`,
    async execute(args: z.input<I>, context?: AdkToolContext): Promise<O> {
      const triggerId = context?.invocationContext?.session?.id ?? context?.sessionId ?? context?.invocationId;
      const outcome = await opts.runtime.run(flow, args, {
        runId: newRunId(),
        trigger: { kind: "google-adk", ...(triggerId !== undefined ? { id: triggerId } : {}) },
      });
      if (outcome.status !== "completed") {
        const detail = outcome.status === "failed" ? outcome.error : `run paused (${outcome.reason})`;
        throw new Error(`Taskwright flow "${flow.id}" did not complete: ${detail}`);
      }
      return outcome.result;
    },
  };
}
