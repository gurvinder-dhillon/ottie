import { describe, expect, it } from "vitest";
import { JournalRunBeginParamsSchema, RunEventSchema, RunIdentitySchema, newRunId } from "./index.js";

// PH0-T23 / ADR-007 §2.4: run identity.

const identity = {
  project: "acme-finance",
  environment: "prod",
  flow: { id: "finance.submit-invoice", version: "1.4.0" },
  trigger: { kind: "schedule", id: "nightly" },
  worker: { id: "w-eu-1:4242", host: "worker-eu-1" },
};

describe("run identity", () => {
  it("accepts a full identity and rejects names reports could not filter on", () => {
    expect(RunIdentitySchema.safeParse(identity).success).toBe(true);
    expect(RunIdentitySchema.safeParse({ ...identity, trigger: { kind: "cli" } }).success).toBe(true);
    for (const bad of [
      { ...identity, project: "Acme Finance" },
      { ...identity, environment: "" },
      { ...identity, environment: "x".repeat(65) },
      { ...identity, trigger: { kind: "Cron Job" } },
      { ...identity, flow: { id: "f" } },
    ]) {
      expect(RunIdentitySchema.safeParse(bad).success).toBe(false);
    }
    expect(JournalRunBeginParamsSchema.safeParse({ runId: "r", identity }).success).toBe(true);
    expect(JournalRunBeginParamsSchema.safeParse({ runId: "r" }).success).toBe(true);
  });

  it("puts project, environment and flow on events, and still reads older events without them", () => {
    const base = { type: "run.started", seq: 1, run_id: "r", ts: "2026-12-02T10:00:00.000Z", model_calls: 0 };
    expect(RunEventSchema.parse({ ...base, project: "acme", environment: "dev", flow_id: "f" })).toMatchObject({
      project: "acme",
    });
    expect(RunEventSchema.safeParse(base).success).toBe(true);
  });

  it("makes run ids that sort by time and do not collide", () => {
    const a = newRunId(Date.parse("2026-12-02T10:00:00.000Z"));
    const b = newRunId(Date.parse("2026-12-02T10:00:00.001Z"));
    expect(a).toMatch(/^run_[0-9a-hjkmnp-tv-z]{26}$/);
    expect(a < b).toBe(true);
    const ids = new Set(Array.from({ length: 10_000 }, () => newRunId(0)));
    expect(ids.size).toBe(10_000);
  });
});
