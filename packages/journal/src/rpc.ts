// SPDX-License-Identifier: Apache-2.0
// The step journal over JSON-RPC (ADR-004 §2.6). A step body runs in another process, usually Python; it asks the
// kernel's journal what to do before each step and sends the result back before the next step starts.

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  JSON_RPC_ERROR_CODES,
  JSON_RPC_VERSION,
  JournalRunBeginParamsSchema,
  JournalRunEndParamsSchema,
  JournalStepBeginParamsSchema,
  JournalStepCompleteParamsSchema,
  JournalStepProbedParamsSchema,
  PROTOCOL_METHODS,
} from "@taskwright/protocol";
import type { z } from "@taskwright/protocol";
import type { Journal, Json, StepPolicy } from "./journal.js";

type Handler = (params: unknown) => unknown;

export interface JsonRpcReply {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

function parsed<S extends z.ZodType>(schema: S, params: unknown): z.infer<S> {
  const result = schema.safeParse(params);
  if (!result.success) throw new InvalidParams(result.error.message);
  return result.data;
}

class InvalidParams extends Error {}

function policyOf(policy: z.infer<typeof JournalStepBeginParamsSchema>["policy"]): StepPolicy {
  const out: { -readonly [K in keyof StepPolicy]: StepPolicy[K] } = {};
  if (policy?.readOnly !== undefined) out.readOnly = policy.readOnly;
  if (policy?.idempotencyKey !== undefined) out.idempotencyKey = policy.idempotencyKey;
  if (policy?.retry !== undefined) out.retry = policy.retry;
  if (policy?.check !== undefined) out.check = policy.check;
  return out;
}

/** Maps each `journal/*` method onto the journal. Pure: one request in, one reply out. */
export function createJournalRpcHandler(journal: Journal): (message: unknown) => JsonRpcReply {
  const handlers: Record<string, Handler> = {
    [PROTOCOL_METHODS.JOURNAL_RUN_BEGIN]: (p) => {
      const { runId, identity } = parsed(JournalRunBeginParamsSchema, p);
      return journal.beginRun(runId, identity);
    },
    [PROTOCOL_METHODS.JOURNAL_RUN_END]: (p) => {
      const { runId, outcome } = parsed(JournalRunEndParamsSchema, p);
      if (outcome.status === "completed") journal.completeRun(runId, outcome.result as Json);
      else journal.failRun(runId, outcome.error, outcome.step);
      return { ok: true };
    },
    [PROTOCOL_METHODS.JOURNAL_STEP_BEGIN]: (p) => {
      const { runId, seq, name, policy } = parsed(JournalStepBeginParamsSchema, p);
      return journal.beginStep(runId, seq, name, policyOf(policy));
    },
    [PROTOCOL_METHODS.JOURNAL_STEP_PROBED]: (p) => {
      const { runId, name, done, result } = parsed(JournalStepProbedParamsSchema, p);
      if (done && result === undefined) throw new InvalidParams("a probe that reports done must carry its result");
      return journal.probeResult(runId, name, done ? { done: true, result: result as Json } : { done: false });
    },
    [PROTOCOL_METHODS.JOURNAL_STEP_COMPLETE]: (p) => {
      const { runId, name, result } = parsed(JournalStepCompleteParamsSchema, p);
      journal.completeStep(runId, name, result as Json);
      return { ok: true };
    },
  };

  return (message) => {
    const request = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown } | null;
    const id = typeof request?.id === "string" || typeof request?.id === "number" ? request.id : null;
    const fail = (code: number, text: string): JsonRpcReply => ({
      jsonrpc: JSON_RPC_VERSION,
      id,
      error: { code, message: text },
    });
    if (request?.jsonrpc !== JSON_RPC_VERSION || typeof request.method !== "string") {
      return fail(JSON_RPC_ERROR_CODES.INVALID_REQUEST, "not a JSON-RPC 2.0 request");
    }
    const handler = handlers[request.method];
    if (!handler) return fail(JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND, `unknown method ${request.method}`);
    try {
      return { jsonrpc: JSON_RPC_VERSION, id, result: handler(request.params) };
    } catch (error) {
      if (error instanceof InvalidParams) return fail(JSON_RPC_ERROR_CODES.INVALID_PARAMS, error.message);
      return fail(JSON_RPC_ERROR_CODES.INTERNAL_ERROR, error instanceof Error ? error.message : String(error));
    }
  };
}

/**
 * Serves the journal over newline-delimited JSON-RPC on a pair of streams (for example a child process's stdio).
 * Resolves when the input ends.
 */
export async function serveJournalRpc(journal: Journal, input: Readable, output: Writable): Promise<void> {
  const handle = createJournalRpcHandler(journal);
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      output.write(
        JSON.stringify({
          jsonrpc: JSON_RPC_VERSION,
          id: null,
          error: { code: JSON_RPC_ERROR_CODES.PARSE_ERROR, message: "invalid JSON" },
        }) + "\n",
      );
      continue;
    }
    output.write(JSON.stringify(handle(message)) + "\n");
  }
}
