---
title: "Trace Bundle Format"
---

<Badge type="info" text="Reference" /> <Badge type="tip" text="PH1-T09" />

# Trace Bundle Format (`taskwright-trace/1`)

A trace bundle is a portable record of one run: a folder you can zip, attach to an issue or open in the trace viewer (PH1-T10). Turn it on with `taskwright run --trace`, or with `createRuntime({ trace: { dir } })` in code.

## Layout

```
.taskwright/traces/<run id>/
  manifest.json          format, run identity, attempts, summary
  events.jsonl           the run's events; actions carry the flow's file:line:column
  network.jsonl          web requests (metadata only)
  heals.json             heals the run accepted, with their new fingerprints (for `taskwright fix --apply-heals`)
  index.html             the trace viewer: open it in a browser
  a1/000-<step>/         one folder per step that ran, per attempt
    <target>.tree.json   the target's UI tree after the step (no refs)
    <target>.diff.json   what changed since the previous capture: added, removed, changed
    <target>.png         screenshot after the step, when it is safe to keep (below)
```

- **Attempts.** `manifest.json` has one attempt for every time the run started or resumed in a traced process. Each attempt lists the steps whose bodies ran in it, with their status, error, duration, code location and captures. Replayed steps are not listed again.
- **Child runs** (`ctx.callFlow`) get their own bundle, named after the child's run id (`<parent>_<name>`). Its `identity.trigger` points to the parent.
- **Model cost:** `model.called` events may carry `input_tokens`, `output_tokens` and `cost_usd`. The summary adds up `cost_usd`, next to `model_calls`.

## The viewer

Every bundle has an `index.html` (PH1-T10), refreshed when each attempt ends. Open it from disk with no server or install, or with `taskwright trace <run-id> --open`. It shows:

- the run's identity, status, attempts, model calls and cost;
- each step that ran, with its status, duration, code line and heal badges;
- each step's heals, with strategy, score and reason, and its actions, with the flow's `file:line:column` and errors;
- each step's screen after the step (screenshot, tree diff, full tree), side by side;
- the network table.

A failed run opens on its failed step.

The page treats the bundle's content as data:

- it renders every value as text, never as markup;
- its Content-Security-Policy allows no network and only its own script, pinned by hash, so injected markup could not run a script even through a bug.

A UI test plants script payloads in a step name, a field name and a selector, and checks that nothing runs.

## What never goes into a bundle (Threat Model T1)

- **Secret values.** Every text file is written through the run's secret masker. Drivers already leave the values of fields that received a secret out of trees.
- **Screenshots that could show a secret the run typed:**
  - A target that no secret was typed into is captured as is.
  - Once a secret was typed into a target, a screenshot is kept only if its driver declares `redactedScreenshots`. Playwright does: it paints a black box over those fields and over password inputs.
  - For other drivers the screenshot is skipped, and the reason is recorded. agent-desktop is one of them, today.
- **Request contents.** Network entries carry the method, the origin and path, the query parameter **names** (values become `*`), the status, the resource type and the timing. They never carry headers, cookies or bodies.
- **Other apps.** Screenshots and trees are only taken of targets the run opened or launched (AGENTS.md §7).

## Why not Playwright's own trace

Playwright's trace (`context.tracing`) records action parameters and request bodies. The value a driver types for `secrets.ref()` would therefore end up in the trace, and the threat model forbids that. The bundle reuses Playwright where it is safe:

- `page.screenshot({ mask })` for redaction;
- request events for network metadata.

The time-travel viewer is planned to reuse Playwright's ideas (PH1-T10, study only).

## OpenTelemetry

The `trace` service (ADR-006) receives every finished run attempt: the masked events of the attempt, its summary, the run identity and the bundle folder. `@taskwright/trace-otel` implements it with the official `@opentelemetry/api`, and turns each attempt into nested spans:

- one span for the run;
- one for each step;
- one for each action, with the flow's code location;
- one for each model call, with tokens and cost.

The application chooses the OpenTelemetry SDK and exporter. See [`plugins/trace-otel`](https://github.com/gurvinder-dhillon/taskwright/tree/main/plugins/trace-otel). An exporter that fails never changes a run's outcome.
