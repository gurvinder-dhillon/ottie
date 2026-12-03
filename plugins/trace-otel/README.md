# @taskwright/trace-otel

Exports Taskwright runs to OpenTelemetry as both **traces** (PH1-T09) and **metrics** (PH1-T24). It is the `trace` service of ADR-006, and a thin mapping onto the official [`@opentelemetry/api`](https://www.npmjs.com/package/@opentelemetry/api).

Your application owns the OpenTelemetry SDK, the exporter and the backend (Grafana, Datadog, Honeycomb, Jaeger, Prometheus, …), as OpenTelemetry recommends for libraries. `@opentelemetry/api` is a peer dependency, so the plugin and your app share one API instance.

```ts
import { createOtelTracePlugin } from "@taskwright/trace-otel";

// After your OpenTelemetry SDK is set up (for example NodeSDK with OTLP trace + metric exporters):
await kernel.registerPlugin(createOtelTracePlugin()); // uses the global tracer and meter providers
```

Or list it in `taskwright.config.json`; it then uses the global tracer and meter providers.

## Traces

Each run attempt becomes one trace:

| Span            | From                                                                    | Attributes                                                                                                                    |
| --------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `run <flow id>` | the attempt's first to last event                                       | run id and status, project, environment, flow id and version, trigger, worker, `model_calls`, `cost_usd`, trace bundle folder |
| `step <name>`   | `step.started` to completed, failed or paused (replays are zero-length) | step name, attempt, `replayed`, `paused`                                                                                      |
| `action <kind>` | each action, with its duration                                          | selector, target, error code, `code.filepath`, `code.lineno`, `code.column`                                                   |
| `model <name>`  | each model call                                                         | `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `cost_usd`                                 |

## Metrics (PH1-T24)

Each run attempt also records low-cardinality OpenTelemetry metrics (no per-run IDs or file paths on metric labels). All metrics share the attributes `taskwright.project`, `taskwright.environment`, `taskwright.flow.id`, `taskwright.run.status`, and `taskwright.trigger.kind`.

| Metric                    | Instrument | Unit     | Meaning                                             |
| ------------------------- | ---------- | -------- | --------------------------------------------------- |
| `taskwright.runs`         | Counter    | `{run}`  | Total run attempts                                  |
| `taskwright.runs.failed`  | Counter    | `{run}`  | Run attempts that ended in `failed` status          |
| `taskwright.runs.paused`  | Counter    | `{run}`  | Run attempts that paused for human intervention     |
| `taskwright.run.duration` | Histogram  | `ms`     | Run attempt duration in milliseconds                |
| `taskwright.model.calls`  | Counter    | `{call}` | Model calls made during the attempt (`0` when pure) |
| `taskwright.model.cost`   | Counter    | `USD`    | Reported model cost in USD                          |

### Example PromQL / Grafana dashboard queries

Taskwright does not ship its own analytics engine (ADR-007 §2.3); scrape or OTLP-export into Prometheus / Grafana and build panels directly on these metrics:

```promql
# Failure rate by flow (over 15m)
sum by (taskwright_flow_id) (rate(taskwright_runs_failed_total[15m]))
  / sum by (taskwright_flow_id) (rate(taskwright_runs_total[15m]))

# Pause rate (human-intervention rate) by environment
sum by (taskwright_environment) (rate(taskwright_runs_paused_total[15m]))
  / sum by (taskwright_environment) (rate(taskwright_runs_total[15m]))

# p95 run duration (ms) by flow
histogram_quantile(0.95, sum by (le, taskwright_flow_id) (rate(taskwright_run_duration_milliseconds_bucket[15m])))

# Model calls and USD spend over 24h
sum by (taskwright_project, taskwright_flow_id) (increase(taskwright_model_calls_total[24h]))
sum by (taskwright_project, taskwright_flow_id) (increase(taskwright_model_cost_USD_total[24h]))
```

The plugin reads only the journaled events, which are already masked (Threat Model T1). An exporter that fails never changes a run's outcome.

Licence: Apache-2.0.
