import { describe, expect, it } from "vitest";
import {
  RunEventInputSchema,
  RunEventSchema,
  RunEventSummarySchema,
  formatRunEventsJsonl,
  summarizeRunEvents,
} from "./events.js";
import type { RunEvent } from "./events.js";

describe("@taskwright/protocol run events (PH0-T11)", () => {
  it("validates compact RunEvent records including model_calls", () => {
    const ev = RunEventSchema.parse({
      seq: 1,
      run_id: "run-42",
      ts: "2026-12-02T20:00:00.000Z",
      type: "run.started",
      resumed: false,
      model_calls: 0,
    });
    expect(ev.model_calls).toBe(0);

    const actionEv = RunEventSchema.parse({
      seq: 2,
      run_id: "run-42",
      ts: "2026-12-02T20:00:00.050Z",
      type: "action.completed",
      step: "submit-invoice",
      target_id: "web-1",
      selector: "role=button[name='Submit']",
      action: "click",
      duration_ms: 14.5,
      model_calls: 0,
    });
    expect(actionEv.action).toBe("click");

    expect(
      RunEventSchema.safeParse({ seq: 0, run_id: "r1", ts: "now", type: "run.started", model_calls: 0 }).success,
    ).toBe(false);
    expect(
      RunEventSchema.safeParse({ seq: 1, run_id: "r1", ts: "now", type: "run.started", model_calls: -1 }).success,
    ).toBe(false);
    expect(RunEventInputSchema.safeParse({ type: "unknown.event" }).success).toBe(false);
  });

  it("summarizes a deterministic run with model_calls == 0 and formats compact JSONL", () => {
    const events: RunEvent[] = [
      { seq: 1, run_id: "run-1", ts: "2026-12-02T20:00:00.000Z", type: "run.started", resumed: false, model_calls: 0 },
      {
        seq: 2,
        run_id: "run-1",
        ts: "2026-12-02T20:00:00.010Z",
        type: "step.started",
        step: "fill",
        attempt: 1,
        model_calls: 0,
      },
      {
        seq: 3,
        run_id: "run-1",
        ts: "2026-12-02T20:00:00.025Z",
        type: "action.completed",
        step: "fill",
        target_id: "web-1",
        selector: "id=invoice",
        action: "fill",
        duration_ms: 12,
        model_calls: 0,
      },
      {
        seq: 4,
        run_id: "run-1",
        ts: "2026-12-02T20:00:00.030Z",
        type: "step.completed",
        step: "fill",
        attempt: 1,
        duration_ms: 20,
        model_calls: 0,
      },
      {
        seq: 5,
        run_id: "run-1",
        ts: "2026-12-02T20:00:00.035Z",
        type: "run.completed",
        duration_ms: 35,
        model_calls: 0,
      },
    ];

    const summary = RunEventSummarySchema.parse(summarizeRunEvents(events));
    expect(summary).toEqual({
      run_id: "run-1",
      status: "completed",
      event_count: 5,
      steps_started: 1,
      steps_completed: 1,
      steps_replayed: 0,
      steps_failed: 0,
      actions_completed: 1,
      actions_failed: 0,
      model_calls: 0,
      duration_ms: 35,
    });

    const jsonl = formatRunEventsJsonl(events);
    const lines = jsonl.split("\n");
    expect(lines).toHaveLength(5);
    for (const line of lines) {
      expect(RunEventSchema.parse(JSON.parse(line))).toBeDefined();
    }
  });

  it("tracks model_calls and last_error when a run invokes a model and fails", () => {
    const events: RunEvent[] = [
      { seq: 1, run_id: "run-ai", ts: "2026-12-02T20:00:00.000Z", type: "run.started", resumed: false, model_calls: 0 },
      {
        seq: 2,
        run_id: "run-ai",
        ts: "2026-12-02T20:00:00.100Z",
        type: "model.called",
        step: "heal",
        model: "gemini",
        duration_ms: 95,
        model_calls: 1,
      },
      {
        seq: 3,
        run_id: "run-ai",
        ts: "2026-12-02T20:00:00.200Z",
        type: "run.failed",
        step: "heal",
        error: "locator still missing",
        duration_ms: 200,
        model_calls: 1,
      },
    ];
    const summary = summarizeRunEvents(events);
    expect(summary.model_calls).toBe(1);
    expect(summary.status).toBe("failed");
    expect(summary.last_error).toBe("locator still missing");
  });
});

describe("model cost in run summaries (PH1-T09)", () => {
  it("sums cost_usd over model.called events, and omits it when no event reported a cost", () => {
    const base = { run_id: "r", ts: "t" };
    const events = [
      { ...base, seq: 1, type: "run.started", model_calls: 0 },
      {
        ...base,
        seq: 2,
        type: "model.called",
        model_calls: 1,
        model: "m",
        input_tokens: 900,
        output_tokens: 120,
        cost_usd: 0.0021,
      },
      { ...base, seq: 3, type: "model.called", model_calls: 2, model: "m", cost_usd: 0.0004 },
      { ...base, seq: 4, type: "action.completed", model_calls: 2, location: "flows/a.ts:3:7" },
    ].map((e) => RunEventSchema.parse(e));
    expect(summarizeRunEvents(events)).toMatchObject({ model_calls: 2, cost_usd: 0.0025 });
    expect(summarizeRunEvents(events.slice(0, 1))).not.toHaveProperty("cost_usd");
    expect(events[3]?.location).toBe("flows/a.ts:3:7");
  });
});
