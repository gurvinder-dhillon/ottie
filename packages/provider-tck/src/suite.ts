import { performance } from "node:perf_hooks";
import { isProcessAlive, listProcessTreePids } from "@taskwright/core";
import {
  ActionResultSchema,
  CanHandleScoreSchema,
  DriverCapabilitiesSchema,
  SnapshotResultSchema,
  TargetDescriptorSchema,
} from "@taskwright/protocol";
import type { UiNode } from "@taskwright/protocol";
import type { TckAdapter, TckCheckResult, TckReport, TckSession } from "./adapter.js";

const DEFAULT_TIMEOUT_BUDGET_MS = 5_000;

function withTimeout<T>(promise: Promise<T>, budgetMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded timeout budget of ${budgetMs}ms`));
    }, budgetMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

function assertUniqueRefs(root: UiNode): void {
  const seen = new Set<string>();
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (seen.has(node.ref)) {
      throw new Error(`Duplicate UiNode ref "${node.ref}" within a single snapshot`);
    }
    seen.add(node.ref);
    if (node.children) {
      for (const child of node.children) {
        stack.push(child);
      }
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPidsGone(pids: number[], timeoutMs = 2_000): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = pids.filter((pid) => isProcessAlive(pid) || listProcessTreePids(pid).length > 0);
    if (alive.length === 0) {
      return [];
    }
    await delay(25);
  }
  return pids.filter((pid) => isProcessAlive(pid) || listProcessTreePids(pid).length > 0);
}

interface TckCheckDef {
  readonly id: string;
  readonly title: string;
  run(session: TckSession, budgetMs: number): Promise<void>;
  /** When true, the check itself invokes `session.cleanup()`. */
  readonly managesCleanup?: boolean;
}

const CHECKS: readonly TckCheckDef[] = [
  {
    id: "descriptor-and-routing",
    title: "Capabilities, canHandle scoring and listTargets()",
    async run(session, budgetMs) {
      const { provider, target, unhandledTarget } = session;
      if (!provider.id || provider.id.trim().length === 0) {
        throw new Error("provider.id must be a non-empty string");
      }
      DriverCapabilitiesSchema.parse(provider.capabilities);

      const rawScore = await withTimeout(Promise.resolve(provider.canHandle(target)), budgetMs, "canHandle(target)");
      const score = CanHandleScoreSchema.parse(rawScore);
      if (score <= 0) {
        throw new Error(`Expected canHandle(${target.id}) > 0 for supported target, got ${score}`);
      }

      if (unhandledTarget) {
        const rawUnhandled = await withTimeout(
          Promise.resolve(provider.canHandle(unhandledTarget)),
          budgetMs,
          "canHandle(unhandledTarget)",
        );
        const unhandledScore = CanHandleScoreSchema.parse(rawUnhandled);
        if (unhandledScore !== 0) {
          throw new Error(
            `Expected canHandle(${unhandledTarget.id}) === 0 for unhandled target, got ${unhandledScore}`,
          );
        }
      }

      const targets = await withTimeout(provider.listTargets(), budgetMs, "listTargets()");
      if (!Array.isArray(targets)) {
        throw new Error("listTargets() must return an array");
      }
      for (const item of targets) {
        TargetDescriptorSchema.parse(item);
      }
      if (!targets.some((t) => t.id === target.id)) {
        throw new Error(`listTargets() did not include fixture target "${target.id}"`);
      }
    },
  },
  {
    id: "node-normalisation",
    title: "Snapshot conforms to canonical UiNode schema with unique refs",
    async run(session, budgetMs) {
      const snap = await withTimeout(session.provider.snapshot(session.target.id), budgetMs, "snapshot()");
      const parsed = SnapshotResultSchema.parse(snap);
      assertUniqueRefs(parsed.root);
    },
  },
  {
    id: "action-and-unknown-target",
    title: "Supported action succeeds and unknown target returns TARGET_NOT_FOUND",
    async run(session, budgetMs) {
      const { provider, target, fillCase } = session;
      if (fillCase) {
        const snap = await withTimeout(provider.snapshot(target.id), budgetMs, "snapshot() before fill");
        const ref = fillCase.findRef(snap.root);
        if (!ref) {
          throw new Error("fillCase.findRef() did not find a target node in snapshot");
        }
        const rawResult = await withTimeout(
          provider.perform(target.id, ref, {
            kind: "fill",
            value: fillCase.value,
          }),
          budgetMs,
          "perform(fill)",
        );
        const parsed = ActionResultSchema.parse(rawResult);
        if (!parsed.ok) {
          throw new Error(`Expected fill action to succeed, got ${parsed.error.code}: ${parsed.error.message}`);
        }
      }

      const unknownResult = await withTimeout(
        provider.perform("__tck_unknown_target__", "@tck:0", { kind: "click" }),
        budgetMs,
        "perform(unknownTarget)",
      );
      const parsedUnknown = ActionResultSchema.parse(unknownResult);
      if (parsedUnknown.ok) {
        throw new Error("Expected perform() on an unknown targetId to fail with TARGET_NOT_FOUND, but got ok: true");
      }
      if (parsedUnknown.error.code !== "TARGET_NOT_FOUND") {
        throw new Error(`Expected error code TARGET_NOT_FOUND for unknown targetId, got ${parsedUnknown.error.code}`);
      }
    },
  },
  {
    id: "stale-ref-handling",
    title: "Outdated refs return retryable STALE_REF",
    async run(session, budgetMs) {
      const { provider, target, staleRefCase } = session;
      const snap1 = await withTimeout(provider.snapshot(target.id), budgetMs, "snapshot() before stale-ref check");

      let staleRef: string;
      const action = staleRefCase?.action ?? { kind: "click" as const };

      if (staleRefCase) {
        const found = staleRefCase.findTargetRef(snap1.root);
        if (!found) {
          throw new Error("staleRefCase.findTargetRef() did not find a node in initial snapshot");
        }
        staleRef = found;
        await withTimeout(
          staleRefCase.invalidate(provider, target.id, snap1.root),
          budgetMs,
          "staleRefCase.invalidate()",
        );
      } else {
        staleRef = "@__tck_stale_gen__:nonexistent";
      }

      const raw = await withTimeout(provider.perform(target.id, staleRef, action), budgetMs, "perform(staleRef)");
      const parsed = ActionResultSchema.parse(raw);
      if (parsed.ok) {
        throw new Error(`Expected perform() with stale ref "${staleRef}" to fail with STALE_REF, but got ok: true`);
      }
      if (parsed.error.code !== "STALE_REF") {
        throw new Error(
          `Expected error code STALE_REF for stale ref "${staleRef}", got ${parsed.error.code}: ${parsed.error.message}`,
        );
      }
      if (!parsed.error.retryable) {
        throw new Error(`Expected STALE_REF error to have retryable: true, got retryable: false`);
      }
    },
  },
  {
    id: "timeout-enforcement",
    title: "Core provider calls complete within the timeout budget",
    async run(session, budgetMs) {
      await withTimeout(session.provider.listTargets(), budgetMs, "listTargets() timeout check");
      await withTimeout(session.provider.snapshot(session.target.id), budgetMs, "snapshot() timeout check");
    },
  },
  {
    id: "leak-free-disposal",
    title: "Disposal is idempotent and leaves zero tracked child processes alive",
    managesCleanup: true,
    async run(session, budgetMs) {
      const pids = session.trackedPids ? session.trackedPids() : [];
      await withTimeout(session.cleanup(), budgetMs, "session.cleanup()");
      // Second dispose must be safe and idempotent.
      if (session.provider.dispose) {
        await withTimeout(Promise.resolve(session.provider.dispose()), budgetMs, "second provider.dispose()");
      }
      if (pids.length > 0) {
        const survivors = await waitForPidsGone(pids, 2_000);
        if (survivors.length > 0) {
          throw new Error(`Leaked child process(es) still alive after disposal: ${survivors.join(", ")}`);
        }
      }
    },
  },
];

/**
 * Runs the Provider TCK v0 conformance suite against any `DriverProvider`
 * through its `TckAdapter` (in-process or stdio).
 */
export async function runProviderTck(adapter: TckAdapter): Promise<TckReport> {
  const suiteStart = performance.now();
  const checks: TckCheckResult[] = [];

  for (const check of CHECKS) {
    const start = performance.now();
    let session: TckSession | undefined;
    let cleanedUp = false;

    try {
      session = await adapter.setup();
      const budgetMs = session.timeoutBudgetMs ?? DEFAULT_TIMEOUT_BUDGET_MS;
      await check.run(session, budgetMs);
      if (check.managesCleanup) {
        cleanedUp = true;
      }
      checks.push({
        id: check.id,
        title: check.title,
        passed: true,
        durationMs: Number((performance.now() - start).toFixed(2)),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      checks.push({
        id: check.id,
        title: check.title,
        passed: false,
        durationMs: Number((performance.now() - start).toFixed(2)),
        error: message,
      });
    } finally {
      if (session && !cleanedUp) {
        try {
          await session.cleanup();
        } catch {
          // Best-effort teardown when a check already failed.
        }
      }
    }
  }

  const passedCount = checks.filter((c) => c.passed).length;
  const failedCount = checks.length - passedCount;

  return {
    adapter: adapter.name,
    host: adapter.host,
    passed: failedCount === 0,
    passedCount,
    failedCount,
    totalDurationMs: Number((performance.now() - suiteStart).toFixed(2)),
    checks,
  };
}

/**
 * Formats a `TckReport` as a clear, human- and agent-readable summary.
 */
export function formatTckReport(report: TckReport): string {
  const status = report.passed ? "PASS" : "FAIL";
  const lines = [
    `Provider TCK [${status}] ${report.adapter} (host=${report.host}) — ${report.passedCount}/${report.checks.length} passed (${report.totalDurationMs}ms)`,
  ];

  for (const check of report.checks) {
    const mark = check.passed ? "✓" : "✗";
    lines.push(`  ${mark} ${check.id}: ${check.title} (${check.durationMs}ms)`);
    if (!check.passed && check.error) {
      lines.push(`      Reason: ${check.error}`);
    }
  }

  return lines.join("\n");
}
