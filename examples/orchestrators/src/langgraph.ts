// SPDX-License-Identifier: Apache-2.0
// Thin LangGraph node adapter (ADR-006 §11): maps a StateGraph node onto createRuntime().run()
// and forwards the LangGraph thread_id as Ottie run identity (trigger: { kind: "langgraph", id }).

import { newRunId } from "@ottie-ai/sdk";
import type { Json, Runtime, Workflow, z } from "@ottie-ai/sdk";

/** Minimal subset of LangGraph's RunnableConfig used by StateGraph nodes. */
export interface LangGraphNodeConfig {
  readonly configurable?: Readonly<Record<string, unknown>>;
}

export interface OttieNodeOptions<TState, I extends z.ZodType, O extends Json> {
  readonly runtime: Runtime;
  /** Extracts the workflow input from graph state. */
  readonly mapInput: (state: TState) => z.input<I>;
  /** Merges the workflow result back into a partial LangGraph state update. */
  readonly mapOutput: (result: O, state: TState) => Partial<TState>;
}

/**
 * Wraps any Ottie `Workflow` as a LangGraph `StateGraph` node function.
 * Pass directly to `graph.addNode("submit_invoice", ottieNode(flow, { ... }))`.
 */
export function ottieNode<TState, I extends z.ZodType, O extends Json>(
  flow: Workflow<I, O>,
  opts: OttieNodeOptions<TState, I, O>,
): (state: TState, config?: LangGraphNodeConfig) => Promise<Partial<TState>> {
  return async (state, config) => {
    const threadId = typeof config?.configurable?.["thread_id"] === "string" ? config.configurable["thread_id"] : undefined;
    const outcome = await opts.runtime.run(flow, opts.mapInput(state), {
      runId: newRunId(),
      trigger: { kind: "langgraph", ...(threadId !== undefined ? { id: threadId } : {}) },
    });
    if (outcome.status !== "completed") {
      const detail = outcome.status === "failed" ? outcome.error : `run paused (${outcome.reason})`;
      throw new Error(`Ottie flow "${flow.id}" did not complete: ${detail}`);
    }
    return opts.mapOutput(outcome.result, state);
  };
}
