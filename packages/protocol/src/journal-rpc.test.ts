import { describe, expect, it } from "vitest";
import {
  JournalRunEndParamsSchema,
  JournalStepBeginParamsSchema,
  JournalStepCompleteParamsSchema,
  JournalStepDecisionSchema,
  PROTOCOL_METHODS,
  ProtocolRpcRequestSchema,
} from "./index.js";

// PH0-T05 / ADR-004 §2.6: the journal RPC that lets a step body run in another process.

describe("journal RPC contract", () => {
  it("accepts a step begin with a policy, and every kind of decision", () => {
    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: PROTOCOL_METHODS.JOURNAL_STEP_BEGIN,
      params: { runId: "run-1", seq: 0, name: "read-config", policy: { readOnly: true } },
    };
    expect(ProtocolRpcRequestSchema.safeParse(request).success).toBe(true);
    for (const decision of [
      { decision: "replay", result: { a: [1, null, "x"] } },
      { decision: "run", attempt: 2 },
      { decision: "probe" },
      { decision: "pause", reason: "interrupted" },
    ]) {
      expect(JournalStepDecisionSchema.safeParse(decision).success).toBe(true);
    }
  });

  it("rejects malformed journal messages", () => {
    expect(JournalStepBeginParamsSchema.safeParse({ runId: "", seq: 0, name: "x" }).success).toBe(false);
    expect(JournalStepBeginParamsSchema.safeParse({ runId: "r", seq: -1, name: "x" }).success).toBe(false);
    expect(
      JournalStepBeginParamsSchema.safeParse({ runId: "r", seq: 0, name: "x", policy: { retry: "always" } }).success,
    ).toBe(false);
    expect(JournalStepDecisionSchema.safeParse({ decision: "run", attempt: 0 }).success).toBe(false);
    expect(JournalStepCompleteParamsSchema.safeParse({ runId: "r", name: "x" }).success).toBe(false);
    expect(JournalRunEndParamsSchema.safeParse({ runId: "r", outcome: { status: "paused" } }).success).toBe(false);
  });
});
