// SPDX-License-Identifier: Apache-2.0
// Reusable run-query conformance suite for any `executor` service plugin (ADR-007 §2.3, PH1-T24).
// Uses only Node's `node:assert/strict` so plugins can invoke it from Vitest, `node:test`, or a CLI script.

import assert from "node:assert/strict";
import type { ExecutorService } from "./executor.js";
import { PauseRequestError } from "./journal.js";

/** Context returned by an executor plugin's factory for `runExecutorQueryConformance`. */
export interface ExecutorQueryConformanceContext {
  readonly executor: ExecutorService;
  /** Optional deterministic clock hook; when provided, tests exact ISO timestamps and timezone offsets. */
  readonly setClock?: (iso: string) => void;
  /** Optional teardown called in a `finally` block after the suite finishes. */
  readonly cleanup?: () => void | Promise<void>;
}

export type ExecutorQueryConformanceFactory = () =>
  ExecutorQueryConformanceContext | Promise<ExecutorQueryConformanceContext>;

export interface QueryConformanceResult {
  readonly checks: readonly string[];
}

const WORKER = { id: "worker-1", host: "test-host" } as const;

/**
 * Verifies that an `ExecutorService` implementation satisfies the PH1-T24 run-query contract:
 * filtering by `project`, `environment`, `flowId`, `status`, `triggerKind`, `triggerId`, `since`,
 * `until`, `limit`, combined filters, and per-run `steps`, `events`, and `eventSummary`.
 */
export async function runExecutorQueryConformance(
  factory: ExecutorQueryConformanceFactory,
): Promise<QueryConformanceResult> {
  const ctx = await factory();
  const checks: string[] = [];
  const check = (name: string, fn: () => void | Promise<void>): Promise<void> =>
    Promise.resolve(fn()).then(() => {
      checks.push(name);
    });

  try {
    const { executor, setClock } = ctx;

    // Seed 4 runs spanning projects, environments, flows, statuses, triggers and timestamps.
    setClock?.("2026-04-01T10:00:00.000Z");
    const r1 = await executor.run(
      "q-run-1",
      async (wf) => {
        await wf.step("fetch", () => "ok", { readOnly: true });
        return "done-1";
      },
      {
        identity: {
          project: "billing",
          environment: "prod",
          flow: { id: "invoice-sync", version: "1.0.0" },
          trigger: { kind: "schedule", id: "nightly" },
          worker: WORKER,
        },
      },
    );
    assert.equal(r1.status, "completed");
    await executor.recordEvent("q-run-1", {
      type: "model.called",
      model: "claude-sonnet-4-6",
      cost_usd: 0.012,
      input_tokens: 1200,
      output_tokens: 300,
    });

    setClock?.("2026-04-02T10:00:00.000Z");
    const r2 = await executor.run(
      "q-run-2",
      async (wf) => {
        await wf.step("fetch", () => {
          throw new Error("upstream 503");
        });
        return "unreachable";
      },
      {
        identity: {
          project: "billing",
          environment: "staging",
          flow: { id: "invoice-sync", version: "1.0.0" },
          trigger: { kind: "cli", id: "manual-1" },
          worker: WORKER,
        },
      },
    );
    assert.equal(r2.status, "failed");

    setClock?.("2026-04-03T10:00:00.000Z");
    const r3 = await executor.run(
      "q-run-3",
      async (wf) => {
        await wf.step("approve", () => {
          throw new PauseRequestError("manager approval required");
        });
        return "unreachable";
      },
      {
        identity: {
          project: "billing",
          environment: "prod",
          flow: { id: "payout", version: "1.0.0" },
          trigger: { kind: "flow", id: "q-run-1" },
          worker: WORKER,
        },
      },
    );
    assert.equal(r3.status, "paused");

    setClock?.("2026-04-04T10:00:00.000Z");
    const r4 = await executor.run(
      "q-run-4",
      async (wf) => {
        await wf.step("ping", () => "pong", { readOnly: true });
        return "done-4";
      },
      {
        identity: {
          project: "ops",
          environment: "prod",
          flow: { id: "healthcheck", version: "1.0.0" },
          trigger: { kind: "schedule", id: "hourly" },
          worker: WORKER,
        },
      },
    );
    assert.equal(r4.status, "completed");

    const all = await executor.listRuns();
    const ids = (runs: ReadonlyArray<{ readonly runId: string }>): string[] => runs.map((r) => r.runId);

    await check("unfiltered listRuns returns all runs in chronological order", () => {
      assert.deepEqual(ids(all), ["q-run-1", "q-run-2", "q-run-3", "q-run-4"]);
    });

    await check("filter by project", async () => {
      assert.deepEqual(ids(await executor.listRuns({ project: "billing" })), ["q-run-1", "q-run-2", "q-run-3"]);
      assert.deepEqual(ids(await executor.listRuns({ project: "ops" })), ["q-run-4"]);
      assert.deepEqual(ids(await executor.listRuns({ project: "unknown" })), []);
    });

    await check("filter by environment", async () => {
      assert.deepEqual(ids(await executor.listRuns({ environment: "prod" })), ["q-run-1", "q-run-3", "q-run-4"]);
      assert.deepEqual(ids(await executor.listRuns({ environment: "staging" })), ["q-run-2"]);
    });

    await check("filter by flowId", async () => {
      assert.deepEqual(ids(await executor.listRuns({ flowId: "invoice-sync" })), ["q-run-1", "q-run-2"]);
      assert.deepEqual(ids(await executor.listRuns({ flowId: "payout" })), ["q-run-3"]);
    });

    await check("filter by status", async () => {
      assert.deepEqual(ids(await executor.listRuns({ status: "completed" })), ["q-run-1", "q-run-4"]);
      assert.deepEqual(ids(await executor.listRuns({ status: "failed" })), ["q-run-2"]);
      assert.deepEqual(ids(await executor.listRuns({ status: "paused" })), ["q-run-3"]);
    });

    await check("filter by triggerKind and triggerId", async () => {
      assert.deepEqual(ids(await executor.listRuns({ triggerKind: "schedule" })), ["q-run-1", "q-run-4"]);
      assert.deepEqual(ids(await executor.listRuns({ triggerKind: "flow", triggerId: "q-run-1" })), ["q-run-3"]);
    });

    const t2 = all[1]?.createdAt;
    const t3 = all[2]?.createdAt;
    assert.ok(t2 && t3, "seeded runs must expose ISO createdAt timestamps");

    await check("filter by since (inclusive)", async () => {
      const matched = await executor.listRuns({ since: t2 });
      assert.ok(matched.every((r) => Date.parse(r.createdAt) >= Date.parse(t2)));
      if (setClock) {
        assert.deepEqual(ids(matched), ["q-run-2", "q-run-3", "q-run-4"]);
      }
    });

    await check("filter by until (inclusive)", async () => {
      const matched = await executor.listRuns({ until: t3 });
      assert.ok(matched.every((r) => Date.parse(r.createdAt) <= Date.parse(t3)));
      if (setClock) {
        assert.deepEqual(ids(matched), ["q-run-1", "q-run-2", "q-run-3"]);
      }
    });

    await check("filter by since + until window", async () => {
      const matched = await executor.listRuns({ since: t2, until: t3 });
      assert.ok(
        matched.every((r) => Date.parse(r.createdAt) >= Date.parse(t2) && Date.parse(r.createdAt) <= Date.parse(t3)),
      );
      if (setClock) {
        assert.deepEqual(ids(matched), ["q-run-2", "q-run-3"]);
        // Also verify timezone-offset normalization (12:00+02:00 === 10:00Z).
        const offsetMatched = await executor.listRuns({
          since: "2026-04-02T12:00:00+02:00",
          until: "2026-04-03T12:00:00+02:00",
        });
        assert.deepEqual(ids(offsetMatched), ["q-run-2", "q-run-3"]);
      }
    });

    await check("filter by limit", async () => {
      assert.deepEqual(ids(await executor.listRuns({ limit: 2 })), ["q-run-1", "q-run-2"]);
      assert.deepEqual(ids(await executor.listRuns({ limit: 0 })), []);
      assert.deepEqual(ids(await executor.listRuns({ project: "billing", limit: 1 })), ["q-run-1"]);
    });

    await check("combined filters (project + environment + status)", async () => {
      assert.deepEqual(ids(await executor.listRuns({ project: "billing", environment: "prod", status: "paused" })), [
        "q-run-3",
      ]);
    });

    await check("steps, events, and eventSummary are queryable per run", async () => {
      const steps = await executor.steps("q-run-1");
      assert.equal(steps.length, 1);
      assert.equal(steps[0]?.name, "fetch");
      assert.equal(steps[0]?.status, "done");

      const events = await executor.events("q-run-1");
      const modelEvent = events.find((e) => e.type === "model.called");
      assert.ok(modelEvent, "expected model.called event");
      assert.equal(modelEvent.model, "claude-sonnet-4-6");

      const summary = await executor.eventSummary("q-run-1");
      assert.equal(summary.model_calls, 1);
      assert.equal(summary.cost_usd, 0.012);
    });

    await check("rejects invalid since, until, and limit values", async () => {
      await assert.rejects(() => executor.listRuns({ since: "not-a-date" }), /since/i);
      await assert.rejects(() => executor.listRuns({ until: "not-a-date" }), /until/i);
      await assert.rejects(() => executor.listRuns({ limit: -1 }), /limit/i);
      await assert.rejects(() => executor.listRuns({ limit: 1.5 }), /limit/i);
    });

    return { checks };
  } finally {
    await ctx.cleanup?.();
  }
}
