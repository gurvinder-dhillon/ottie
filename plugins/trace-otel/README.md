# @taskwright/trace-otel

Exports Taskwright runs to OpenTelemetry (PH1-T09). It is the `trace` service of ADR-006, and a thin mapping onto the official [`@opentelemetry/api`](https://www.npmjs.com/package/@opentelemetry/api).

Your application owns the OpenTelemetry SDK, the exporter and the backend (Grafana, Datadog, Honeycomb, Jaeger, …), as OpenTelemetry recommends for libraries. `@opentelemetry/api` is a peer dependency, so the plugin and your app share one API instance.

```ts
import { createOtelTracePlugin } from "@taskwright/trace-otel";

// After your OpenTelemetry SDK is set up (for example NodeSDK with an OTLP exporter):
await kernel.registerPlugin(createOtelTracePlugin()); // uses the global tracer provider
```

Or list it in `taskwright.config.json`; it then uses the global tracer provider.

Each run attempt becomes one trace:

| Span            | From                                                                    | Attributes                                                                                                                    |
| --------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `run <flow id>` | the attempt's first to last event                                       | run id and status, project, environment, flow id and version, trigger, worker, `model_calls`, `cost_usd`, trace bundle folder |
| `step <name>`   | `step.started` to completed, failed or paused (replays are zero-length) | step name, attempt, `replayed`, `paused`                                                                                      |
| `action <kind>` | each action, with its duration                                          | selector, target, error code, `code.filepath`, `code.lineno`, `code.column`                                                   |
| `model <name>`  | each model call                                                         | `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `cost_usd`                                 |

The plugin reads only the journaled events, which are already masked (Threat Model T1). An exporter that fails never changes a run's outcome.

Licence: Apache-2.0.
