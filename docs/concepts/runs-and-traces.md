---
title: "Runs and traces"
---

# Runs and traces

Every time a flow runs, Ottie records a **run**: its identity, its outcome, and an event for every step and action. A **trace** adds what happened on screen.

## A run

```bash
ottie run flows/submit-invoice.ts --input-file inputs/invoice.json
```

```text
run_id: run_01…
status: completed
model_calls: 0
result: "Invoice INV-1001 submitted for 250.00"
```

- **Outcome:** `completed` with a result, `paused` at a step (waiting for a person, see [Flows and steps](./flows-and-steps.md)), or `failed` with the step and the error.
- **Identity:** the project, the environment, the flow id and version, what triggered it (`cli`, `sdk`, a schedule, a parent flow) and the worker.
- **Resume:** run it again with `--run-id <id>`: completed steps replay from the journal.
- **`model_calls`:** how many AI model calls the run made. Zero means it was fully deterministic.

Runs live in the project's journal, `.ottie/journal.db` (SQLite), by default.

## Finding runs

```bash
ottie runs                                   # recent runs
ottie runs --status failed --since 2026-12-01
ottie runs <run-id> --steps                  # one run, step by step
ottie runs --json                            # or --csv, for reports
```

## Traces

```bash
ottie run flows/submit-invoice.ts --input-file inputs/invoice.json --trace
ottie trace <run-id> --open
```

A trace bundle is a folder you can open in the viewer or attach to a ticket:

- every step and action, with the line of the flow that called it;
- the accessibility tree before and after each step, as a diff;
- screenshots, and network requests (metadata only);
- heals, and model calls with their cost;
- secrets masked throughout.

## Exporting

The OpenTelemetry plugin (`@ottie-ai/trace-otel`) sends runs to any OpenTelemetry backend: a span per run and per step, and metrics for runs and steps.

## Next

- [Plugins and configuration](./plugins-and-configuration.md)
