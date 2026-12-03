// SPDX-License-Identifier: Apache-2.0
// OpenTelemetry export for Taskwright runs (PH1-T09, ADR-006 `trace` service). A thin mapping (ADR-006 §11) from a
// run's journaled events onto spans through the official `@opentelemetry/api`: the application owns the OTel SDK,
// exporter and backend (Grafana, Datadog, Honeycomb, Jaeger, …), as OpenTelemetry recommends for libraries.
//
//   run <flow id>                 one span per run attempt, with the run identity as attributes
//   ├─ step <name>                from step.started to completed / failed / paused (replays are zero-length)
//   │  ├─ action <kind>           from each action event and its duration, with the flow's code location
//   │  └─ model <name>            model calls with token usage and cost
//
// Events are already masked by the journal (Threat Model T1); nothing else is read.

import { SpanKind, SpanStatusCode, context, metrics, trace } from "@opentelemetry/api";
import type { Attributes, Context, Counter, Histogram, Meter, Span, Tracer } from "@opentelemetry/api";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { DefinedPlugin, RunEvent, ServiceImplementation } from "@taskwright/protocol";
import { TRACE_CONTRACT_VERSION, TRACE_SERVICE } from "@taskwright/trace";
import type { TraceService, TracedRun } from "@taskwright/trace";

export interface OtelTraceOptions {
  /** The tracer to use. Default: `trace.getTracer("taskwright")` from the global tracer provider. */
  readonly tracer?: Tracer;
  /** The meter to use for run metrics (PH1-T24). Default: `metrics.getMeter("taskwright")` from the global meter provider. */
  readonly meter?: Meter;
}

const time = (ts: string): Date => new Date(ts);

function location(value: string | undefined): Attributes {
  const match = value ? /^(.*):(\d+):(\d+)$/.exec(value) : null;
  return match?.[1]
    ? { "code.filepath": match[1], "code.lineno": Number(match[2]), "code.column": Number(match[3]) }
    : {};
}

/** Attributes without undefined values (OTel drops them anyway, but this keeps spans readable). */
function attrs(values: Record<string, string | number | boolean | undefined>): Attributes {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Attributes;
}

function runAttributes(run: TracedRun): Attributes {
  const id = run.identity;
  return attrs({
    "taskwright.run.id": run.runId,
    "taskwright.run.status": run.status,
    "taskwright.project": id?.project,
    "taskwright.environment": id?.environment,
    "taskwright.flow.id": id?.flow.id,
    "taskwright.flow.version": id?.flow.version,
    "taskwright.trigger.kind": id?.trigger.kind,
    "taskwright.trigger.id": id?.trigger.id,
    "taskwright.worker.id": id?.worker.id,
    "taskwright.worker.host": id?.worker.host,
    "taskwright.model_calls": run.summary.model_calls,
    "taskwright.cost_usd": run.summary.cost_usd,
    "taskwright.bundle": run.bundleDir,
  });
}

/** Maps one run attempt onto spans. Exported for tests and for exporters that want the same shape. */
export function exportRunToTracer(tracer: Tracer, run: TracedRun): void {
  const events = run.events;
  const first = events[0];
  const last = events.at(-1);
  if (!first || !last) return;

  const root = tracer.startSpan(
    `run ${run.identity?.flow.id ?? run.runId}`,
    { kind: SpanKind.INTERNAL, startTime: time(first.ts), attributes: runAttributes(run) },
    context.active(),
  );
  const rootContext = trace.setSpan(context.active(), root);
  const steps = new Map<string, { span: Span; ctx: Context }>();
  const parentOf = (event: RunEvent): Context => (event.step && steps.get(event.step)?.ctx) || rootContext;
  const endStep = (event: RunEvent, code: SpanStatusCode, extra: Attributes = {}) => {
    const open = event.step ? steps.get(event.step) : undefined;
    if (!open) return;
    open.span.setAttributes(extra);
    open.span.setStatus(code === SpanStatusCode.ERROR ? { code, message: event.error ?? "failed" } : { code });
    open.span.end(time(event.ts));
    steps.delete(event.step as string);
  };

  for (const event of events) {
    switch (event.type) {
      case "step.started": {
        const span = tracer.startSpan(
          `step ${event.step}`,
          {
            startTime: time(event.ts),
            attributes: attrs({ "taskwright.step.name": event.step, "taskwright.step.attempt": event.attempt }),
          },
          rootContext,
        );
        steps.set(event.step as string, { span, ctx: trace.setSpan(rootContext, span) });
        break;
      }
      case "step.completed":
        endStep(event, SpanStatusCode.OK);
        break;
      case "step.failed":
        endStep(event, SpanStatusCode.ERROR);
        break;
      case "step.paused":
        endStep(
          event,
          SpanStatusCode.UNSET,
          attrs({ "taskwright.step.paused": true, "taskwright.reason": event.error }),
        );
        break;
      case "step.replayed":
        tracer
          .startSpan(
            `step ${event.step}`,
            {
              startTime: time(event.ts),
              attributes: attrs({ "taskwright.step.name": event.step, "taskwright.step.replayed": true }),
            },
            rootContext,
          )
          .end(time(event.ts));
        break;
      case "action.completed":
      case "action.failed": {
        const end = time(event.ts);
        const start = new Date(end.getTime() - (event.duration_ms ?? 0));
        const span = tracer.startSpan(
          `action ${event.action ?? "unknown"}`,
          {
            startTime: start,
            attributes: {
              ...attrs({
                "taskwright.action": event.action,
                "taskwright.selector": event.selector,
                "taskwright.target.id": event.target_id,
                "taskwright.error_code": event.error_code,
              }),
              ...location(event.location),
            },
          },
          parentOf(event),
        );
        if (event.type === "action.failed")
          span.setStatus({ code: SpanStatusCode.ERROR, message: event.error ?? "failed" });
        span.end(end);
        break;
      }
      case "model.called": {
        const end = time(event.ts);
        tracer
          .startSpan(
            `model ${event.model ?? "unknown"}`,
            {
              kind: SpanKind.CLIENT,
              startTime: new Date(end.getTime() - (event.duration_ms ?? 0)),
              attributes: attrs({
                "gen_ai.request.model": event.model,
                "gen_ai.usage.input_tokens": event.input_tokens,
                "gen_ai.usage.output_tokens": event.output_tokens,
                "taskwright.cost_usd": event.cost_usd,
              }),
            },
            parentOf(event),
          )
          .end(end);
        break;
      }
      default:
        break;
    }
  }

  // Steps still open (the process stopped mid-step) end with the run.
  for (const { span } of steps.values()) span.end(time(last.ts));
  if (run.status === "failed") {
    root.setStatus({ code: SpanStatusCode.ERROR, message: run.summary.last_error ?? "run failed" });
  } else if (run.status === "completed") {
    root.setStatus({ code: SpanStatusCode.OK });
  } else {
    root.setAttribute("taskwright.reason", run.summary.last_error ?? "paused");
  }
  root.end(time(last.ts));
}

interface RunMetricInstruments {
  readonly runs: Counter;
  readonly runsFailed: Counter;
  readonly runsPaused: Counter;
  readonly runDuration: Histogram;
  readonly modelCalls: Counter;
  readonly modelCost: Counter;
}

const instrumentCache = new WeakMap<Meter, RunMetricInstruments>();

function instrumentsFor(meter: Meter): RunMetricInstruments {
  let inst = instrumentCache.get(meter);
  if (!inst) {
    inst = {
      runs: meter.createCounter("taskwright.runs", {
        unit: "{run}",
        description: "Total Taskwright run attempts.",
      }),
      runsFailed: meter.createCounter("taskwright.runs.failed", {
        unit: "{run}",
        description: "Taskwright run attempts that ended in failed status.",
      }),
      runsPaused: meter.createCounter("taskwright.runs.paused", {
        unit: "{run}",
        description: "Taskwright run attempts that paused for intervention.",
      }),
      runDuration: meter.createHistogram("taskwright.run.duration", {
        unit: "ms",
        description: "Duration of a Taskwright run attempt in milliseconds.",
      }),
      modelCalls: meter.createCounter("taskwright.model.calls", {
        unit: "{call}",
        description: "Total model calls recorded during Taskwright runs.",
      }),
      modelCost: meter.createCounter("taskwright.model.cost", {
        unit: "USD",
        description: "Reported model cost in USD for Taskwright runs.",
      }),
    };
    instrumentCache.set(meter, inst);
  }
  return inst;
}

/** Low-cardinality attributes for run metrics (no run IDs or per-run paths). */
function metricAttributes(run: TracedRun): Attributes {
  const id = run.identity;
  return attrs({
    "taskwright.project": id?.project,
    "taskwright.environment": id?.environment,
    "taskwright.flow.id": id?.flow.id,
    "taskwright.run.status": run.status,
    "taskwright.trigger.kind": id?.trigger.kind,
  });
}

function durationMsFor(run: TracedRun): number | undefined {
  if (run.summary.duration_ms !== undefined) return run.summary.duration_ms;
  const first = run.events[0];
  const last = run.events.at(-1);
  if (!first || !last) return undefined;
  const delta = Date.parse(last.ts) - Date.parse(first.ts);
  return Number.isFinite(delta) ? Math.max(0, delta) : undefined;
}

/**
 * Records OpenTelemetry metrics for one run attempt (PH1-T24):
 * run count, failure/pause counts, run duration, `model_calls`, and `cost_usd`.
 */
export function recordRunMetrics(meter: Meter, run: TracedRun): void {
  const inst = instrumentsFor(meter);
  const labels = metricAttributes(run);
  inst.runs.add(1, labels);
  if (run.status === "failed") {
    inst.runsFailed.add(1, labels);
  } else if (run.status === "paused") {
    inst.runsPaused.add(1, labels);
  }
  const duration = durationMsFor(run);
  if (duration !== undefined) {
    inst.runDuration.record(duration, labels);
  }
  // `exportRun` is called once per attempt with that attempt's events; count `model.called` events
  // directly so resuming a run never double-counts cumulative `model_calls` from earlier attempts.
  const modelCalls =
    run.events.length > 0 ? run.events.filter((e) => e.type === "model.called").length : run.summary.model_calls;
  inst.modelCalls.add(modelCalls, labels);
  if (run.summary.cost_usd !== undefined) {
    inst.modelCost.add(run.summary.cost_usd, labels);
  }
}

/** A `trace` service that exports every run attempt as OpenTelemetry spans and metrics. */
export function createOtelTraceService(options: OtelTraceOptions = {}): TraceService {
  return {
    async exportRun(run) {
      exportRunToTracer(options.tracer ?? trace.getTracer("taskwright"), run);
      recordRunMetrics(options.meter ?? metrics.getMeter("taskwright"), run);
    },
  };
}

/** The plugin: load it into the kernel (or list it in `taskwright.config.json`) to export runs to OpenTelemetry. */
export function createOtelTracePlugin(options: OtelTraceOptions = {}): DefinedPlugin {
  return definePlugin({
    id: "trace-otel",
    version: "0.1.0",
    provides: {
      services: [
        defineService(
          TRACE_SERVICE,
          TRACE_CONTRACT_VERSION,
          createOtelTraceService(options) as unknown as ServiceImplementation,
        ),
      ],
    },
  });
}

/** Standard plugin factory for configured loading (ADR-003). Uses the global tracer provider. */
export function createPlugin(): DefinedPlugin {
  return createOtelTracePlugin();
}

export default createPlugin();
