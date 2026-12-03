import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SpanStatusCode, metrics, trace } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { TaskwrightKernel } from "@taskwright/core";
import { PauseRequestError, getExecutor } from "@taskwright/journal";
import { definePlugin } from "@taskwright/protocol";
import type { ActionRequest, ActionResult, SecretRef, TargetDescriptor } from "@taskwright/protocol";
import { createRuntime, journalExecutorPlugin, workflow, z } from "@taskwright/sdk";
import { createOtelTracePlugin, createPlugin } from "./index.js";

// PH1-T09 part 2: runs exported as OpenTelemetry spans, checked with the real OTel SDK and an in-memory exporter.

const SECRET = "tw-otel-secret-91d4e2";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  trace.disable();
  metrics.disable();
});

function otel() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  return { exporter, provider, tracer: provider.getTracer("test") };
}

/** A one-field app whose driver resolves secrets itself. */
function appDriver(resolve: (name: string) => Promise<string>) {
  const target: TargetDescriptor = { id: "app-1", kind: "custom", appName: "app" };
  const states = { enabled: true, visible: true, focused: false };
  return {
    id: "app",
    capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
    canHandle: () => 0,
    listTargets: async () => [target],
    launchApp: async () => target,
    closeApp: async () => {},
    snapshot: async () => ({
      snapshotId: "s",
      root: {
        ref: "@w",
        role: "window" as const,
        name: "App",
        states,
        hasChildren: true,
        children: [{ ref: "@f", role: "textbox" as const, name: "Token", states, hasChildren: false }],
      },
    }),
    perform: async (_t: string, _r: string, action: ActionRequest): Promise<ActionResult> => {
      if (action.kind === "fill" && typeof action.value === "object")
        await resolve((action.value as SecretRef).$secret);
      return action.kind === "fill"
        ? { ok: true }
        : {
            ok: false,
            error: { code: "UNSUPPORTED_ACTION", message: `no ${action.kind} with ${SECRET}`, retryable: false },
          };
    },
  };
}

async function setup(plugin = createOtelTracePlugin()) {
  const dir = mkdtempSync(join(tmpdir(), "tw-otel-"));
  dirs.push(dir);
  const kernel = new TaskwrightKernel();
  await kernel.registerPlugin(definePlugin({ id: "s", provides: { secrets: { resolve: async () => SECRET } } }));
  const resolver = kernel.createDriverSecretResolver();
  await kernel.registerPlugin(definePlugin({ id: "app", provides: { driver: appDriver((n) => resolver.resolve(n)) } }));
  await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
  await kernel.registerPlugin(plugin);
  return { kernel, runtime: createRuntime({ kernel, project: "acme", environment: "prod", desktopDriver: "app" }) };
}

let failSecondStep = true;
const flow = workflow({
  id: "finance.otel",
  version: "2.0.0",
  input: z.object({}),
  async run(ctx) {
    const app = await ctx.desktop.launch("app");
    await ctx.step("login", async () => {
      await app.locator("role=textbox[name='Token']").fill(ctx.secrets.ref("TOKEN"));
      return true;
    });
    return ctx.step(
      "summarise",
      async () => {
        // An AI step reports its model call (PH1-T17 will do this for real).
        await getExecutor(kernelRef.services).recordEvent(ctx.runId, {
          type: "model.called",
          step: "summarise",
          model: "claude-haiku-5-5",
          input_tokens: 1200,
          output_tokens: 80,
          cost_usd: 0.0013,
          duration_ms: 40,
        });
        if (failSecondStep) await app.locator("role=textbox[name='Token']").click({ timeoutMs: 50 });
        return "ok";
      },
      { readOnly: true },
    );
  },
});
let kernelRef: TaskwrightKernel;

const byName = (spans: ReadableSpan[], name: string) => spans.filter((s) => s.name === name);
const parentId = (span: ReadableSpan | undefined) => span?.parentSpanContext?.spanId;

describe("@taskwright/trace-otel (PH1-T09)", () => {
  it("exports a run as nested run, step, action and model spans with identity, code locations and cost", async () => {
    const { exporter, tracer } = otel();
    const { kernel, runtime } = await setup(createOtelTracePlugin({ tracer }));
    kernelRef = kernel;
    failSecondStep = true;
    try {
      expect(await runtime.run(flow, {}, { runId: "otel-1" })).toMatchObject({ status: "failed" });
      failSecondStep = false;
      expect(await runtime.run(flow, {}, { runId: "otel-1" })).toMatchObject({ status: "completed" });
    } finally {
      await kernel.dispose();
    }
    const spans = exporter.getFinishedSpans();
    const runs = byName(spans, "run finance.otel");
    expect(runs).toHaveLength(2); // one per attempt
    const [first, second] = runs;
    expect(first?.attributes).toMatchObject({
      "taskwright.run.id": "otel-1",
      "taskwright.run.status": "failed",
      "taskwright.project": "acme",
      "taskwright.environment": "prod",
      "taskwright.flow.version": "2.0.0",
      "taskwright.trigger.kind": "sdk",
    });
    expect(first?.status.code).toBe(SpanStatusCode.ERROR);
    expect(second?.status.code).toBe(SpanStatusCode.OK);

    // Attempt 1: login and summarise ran; summarise failed with a failed click inside it.
    const inFirst = spans.filter((s) => s.spanContext().traceId === first?.spanContext().traceId);
    const login = byName(inFirst, "step login")[0];
    const summarise = byName(inFirst, "step summarise")[0];
    expect(parentId(login)).toBe(first?.spanContext().spanId);
    expect(summarise?.status.code).toBe(SpanStatusCode.ERROR);
    const fill = byName(inFirst, "action fill")[0];
    expect(parentId(fill)).toBe(login?.spanContext().spanId);
    expect(fill?.attributes["code.filepath"]).toMatch(/otel\.test\.ts$/);
    expect(fill?.attributes["code.lineno"]).toEqual(expect.any(Number));
    const click = byName(inFirst, "action click")[0];
    expect(click?.status.code).toBe(SpanStatusCode.ERROR);
    const model = byName(inFirst, "model claude-haiku-5-5")[0];
    expect(parentId(model)).toBe(summarise?.spanContext().spanId);
    expect(model?.attributes).toMatchObject({ "gen_ai.usage.input_tokens": 1200, "taskwright.cost_usd": 0.0013 });
    expect(first?.attributes["taskwright.cost_usd"]).toBe(0.0013);

    // Attempt 2 replays login and reruns summarise.
    const inSecond = spans.filter((s) => s.spanContext().traceId === second?.spanContext().traceId);
    expect(byName(inSecond, "step login")[0]?.attributes["taskwright.step.replayed"]).toBe(true);
    expect(byName(inSecond, "step summarise")[0]?.status.code).toBe(SpanStatusCode.OK);

    // Threat Model T1: the secret the driver typed, and the one in the driver's error, are in no span.
    expect(JSON.stringify(spans.map((s) => [s.name, s.attributes, s.status, s.events]))).not.toContain(SECRET);
  });

  it("uses the global tracer provider when loaded from configuration, and never fails a run", async () => {
    const { exporter, provider } = otel();
    trace.setGlobalTracerProvider(provider);
    const { kernel, runtime } = await setup(createPlugin());
    kernelRef = kernel;
    failSecondStep = false;
    try {
      expect(await runtime.run(flow, {}, { runId: "otel-2" })).toMatchObject({ status: "completed" });
    } finally {
      await kernel.dispose();
    }
    expect(byName(exporter.getFinishedSpans(), "run finance.otel")).toHaveLength(1);

    const broken = definePlugin({
      id: "broken-trace",
      provides: {
        services: [
          (await import("@taskwright/protocol")).defineService("trace", "0.1.0", {
            exportRun: async () => {
              throw new Error("collector down");
            },
          }),
        ],
      },
    });
    const again = await setup(broken);
    kernelRef = again.kernel;
    try {
      expect(await again.runtime.run(flow, {}, { runId: "otel-3" })).toMatchObject({ status: "completed" });
    } finally {
      await again.kernel.dispose();
    }
  });

  it("records run, failure, pause, duration, model_calls and cost metrics via @opentelemetry/sdk-metrics (PH1-T24)", async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const meterProvider = new MeterProvider({ readers: [reader] });
    const meter = meterProvider.getMeter("taskwright-test");
    const { tracer } = otel();

    const pauseFlow = workflow({
      id: "finance.pause",
      version: "1.0.0",
      input: z.object({}),
      async run(ctx) {
        return ctx.step("approve", () => {
          throw new PauseRequestError("needs sign-off");
        });
      },
    });

    const { kernel, runtime } = await setup(createOtelTracePlugin({ tracer, meter }));
    kernelRef = kernel;
    try {
      failSecondStep = true;
      expect(await runtime.run(flow, {}, { runId: "metric-1" })).toMatchObject({ status: "failed" });
      failSecondStep = false;
      expect(await runtime.run(flow, {}, { runId: "metric-1" })).toMatchObject({ status: "completed" });
      expect(await runtime.run(pauseFlow, {}, { runId: "metric-2" })).toMatchObject({ status: "paused" });
      await meterProvider.forceFlush();
    } finally {
      await meterProvider.shutdown();
      await kernel.dispose();
    }

    const exported = exporter.getMetrics();
    const metricMap = new Map(
      exported.flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics.map((m) => [m.descriptor.name, m] as const))),
    );

    expect([...metricMap.keys()].sort()).toEqual([
      "taskwright.model.calls",
      "taskwright.model.cost",
      "taskwright.run.duration",
      "taskwright.runs",
      "taskwright.runs.failed",
      "taskwright.runs.paused",
    ]);

    const runsMetric = metricMap.get("taskwright.runs");
    expect(runsMetric?.dataPoints.reduce((acc, dp) => acc + Number(dp.value), 0)).toBe(3);
    // Low-cardinality check: run IDs must never appear on metric attributes.
    for (const dp of runsMetric?.dataPoints ?? []) {
      expect(dp.attributes["taskwright.run.id"]).toBeUndefined();
      expect(dp.attributes["taskwright.project"]).toBe("acme");
      expect(dp.attributes["taskwright.environment"]).toBe("prod");
    }

    expect(metricMap.get("taskwright.runs.failed")?.dataPoints.reduce((a, dp) => a + Number(dp.value), 0)).toBe(1);
    expect(metricMap.get("taskwright.runs.paused")?.dataPoints.reduce((a, dp) => a + Number(dp.value), 0)).toBe(1);
    expect(metricMap.get("taskwright.model.calls")?.dataPoints.reduce((a, dp) => a + Number(dp.value), 0)).toBe(2);
    expect(metricMap.get("taskwright.model.cost")?.dataPoints.reduce((a, dp) => a + Number(dp.value), 0)).toBeCloseTo(
      0.0026,
      6,
    );
    expect(JSON.stringify(exported)).not.toContain(SECRET);
  });

  it("delivers OTLP/HTTP JSON metrics to a local OpenTelemetry collector (PH1-T24)", async () => {
    const received: Array<{ path: string; body: string }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({ path: req.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const otlpExporter = new OTLPMetricExporter({ url: `http://127.0.0.1:${port}/v1/metrics` });
    const reader = new PeriodicExportingMetricReader({ exporter: otlpExporter, exportIntervalMillis: 60_000 });
    const meterProvider = new MeterProvider({ readers: [reader] });
    const meter = meterProvider.getMeter("taskwright-collector-test");
    const { tracer } = otel();

    const { kernel, runtime } = await setup(createOtelTracePlugin({ tracer, meter }));
    kernelRef = kernel;
    try {
      failSecondStep = true;
      expect(await runtime.run(flow, {}, { runId: "otlp-1" })).toMatchObject({ status: "failed" });
      failSecondStep = false;
      expect(await runtime.run(flow, {}, { runId: "otlp-1" })).toMatchObject({ status: "completed" });
      await meterProvider.forceFlush();
    } finally {
      await meterProvider.shutdown();
      await kernel.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(received[0]?.path).toBe("/v1/metrics");
    const rawBody = received.map((r) => r.body).join("\n");
    expect(rawBody).not.toContain(SECRET);

    const payload = JSON.parse(received[0]?.body ?? "{}") as {
      resourceMetrics?: Array<{
        scopeMetrics?: Array<{
          metrics?: Array<{ name: string }>;
        }>;
      }>;
    };
    const metricNames =
      payload.resourceMetrics?.flatMap(
        (rm) => rm.scopeMetrics?.flatMap((sm) => sm.metrics?.map((m) => m.name) ?? []) ?? [],
      ) ?? [];
    expect(metricNames).toEqual(
      expect.arrayContaining([
        "taskwright.runs",
        "taskwright.runs.failed",
        "taskwright.run.duration",
        "taskwright.model.calls",
        "taskwright.model.cost",
      ]),
    );
  });
});
