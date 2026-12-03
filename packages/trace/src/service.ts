// SPDX-License-Identifier: Apache-2.0
// The `trace` service (ADR-006, ADR-007 §2.3): where finished runs go after the journal. The runtime calls every
// loaded implementation once per run attempt; an exporter (OpenTelemetry, a log shipper) replaces or adds to it.

import type { RunEvent, RunEventSummary, RunIdentity, ServiceLookup } from "@taskwright/protocol";

export const TRACE_SERVICE = "trace";
/** 0.x: may still change before the public alpha. */
export const TRACE_CONTRACT_VERSION = "0.1.0";

/** One finished attempt of a run (a start, or a resume). Events are already masked by the journal. */
export interface TracedRun {
  readonly runId: string;
  readonly identity?: RunIdentity;
  readonly status: "completed" | "paused" | "failed";
  /** Events of this attempt only: from its `run.started` to the end. */
  readonly events: readonly RunEvent[];
  readonly summary: RunEventSummary;
  /** The run's trace bundle folder, when one was written. */
  readonly bundleDir?: string;
}

export interface TraceService {
  /** Exports one run attempt. Must not throw for data it cannot export; the runtime ignores its errors anyway. */
  exportRun(run: TracedRun): Promise<void>;
}

/** The loaded `trace` service, if any. */
export function findTraceService(services: ServiceLookup): TraceService | undefined {
  if (!services.has(TRACE_SERVICE)) return undefined;
  return services.get(TRACE_SERVICE, { contract: `^${TRACE_CONTRACT_VERSION}` }) as unknown as TraceService;
}

/** The events of the latest attempt: from the last `run.started` on. */
export function latestAttempt(events: readonly RunEvent[]): RunEvent[] {
  let start = 0;
  events.forEach((event, i) => {
    if (event.type === "run.started") start = i;
  });
  return events.slice(start);
}
