// SPDX-License-Identifier: Apache-2.0
// `ottie kernel --stdio` (PH1-T01): the kernel as a server for SDKs in other languages, Python first. One
// JSON-RPC 2.0 message per line on stdin and stdout (the kernel protocol, `@ottie-ai/protocol` kernel-rpc.ts):
//   - `journal/*`: the client runs the flow's code and the kernel journals each step (ADR-004);
//   - `target/*` and `locator/*`: pages and apps on the project's configured drivers, through the locator engine;
//   - secret values never leave the kernel: a client passes `{ "$secret": name }`, the driver resolves it, and every
//     message the kernel sends back is masked (Threat Model T1).
// stdout carries protocol messages only; anything a plugin logs goes to stderr. When stdin closes (the client
// exited), every page and app is closed and the kernel exits.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { Journal, createJournalRpcHandler } from "@ottie-ai/journal";
import { LocatorTimeoutError, StrictModeViolationError, createLocator } from "@ottie-ai/locators";
import {
  AiGenerateParamsSchema,
  JournalEventsParamsSchema,
  JournalStepFailedParamsSchema,
  KERNEL_METHODS,
  KERNEL_PROTOCOL_VERSION,
  KernelHelloParamsSchema,
  RunConfigureParamsSchema,
  LocatorPerformParamsSchema,
  LocatorWaitForParamsSchema,
  TargetCloseParamsSchema,
  TargetLaunchDesktopParamsSchema,
  TargetOpenWebParamsSchema,
} from "@ottie-ai/protocol";
import type { DriverProvider, KernelErrorCode, TargetDescriptor } from "@ottie-ai/protocol";
import { OttieKernel } from "@ottie-ai/core";
import { z } from "@ottie-ai/protocol";
import {
  AiProviderMissingError,
  DEFAULT_MODEL_CALL_BUDGET,
  ModelCallBudgetError,
  RunHealer,
  aiRequest,
  callModel,
} from "@ottie-ai/sdk";
import { resolve } from "node:path";
import { resolveJournalPath, resolveRunScope } from "../config.js";
import { loadConfiguredPlugins } from "../plugins.js";
import { createLocalKernel } from "./run.js";

export interface KernelServerOptions {
  readonly cwd: string;
  readonly dbPath?: string;
  readonly input: Readable;
  readonly output: Writable;
  /** Driver ids for web and desktop targets (defaults match the SDK). */
  readonly webDriver?: string;
  readonly desktopDriver?: string;
  readonly version?: string;
  /**
   * Library mode (PH1-T01 slice 3): no project configuration and no lasting journal. Environment secrets, and the
   * web and desktop drivers loaded on first use, as TypeScript library mode does (`web.open`, `desktop.launch`).
   */
  readonly library?: boolean;
}

/** The driver packages library mode loads on first use, by driver id. */
const LIBRARY_DRIVERS: Readonly<Record<string, string>> = {
  playwright: "@ottie-ai/provider-playwright",
  "provider-agent-desktop": "@ottie-ai/provider-agent-desktop",
  "provider-java": "@ottie-ai/provider-java",
};

interface OpenTarget {
  readonly driver: DriverProvider;
  readonly target: TargetDescriptor;
  close(): Promise<void>;
}

class KernelError extends Error {
  constructor(
    readonly code: KernelErrorCode,
    message: string,
  ) {
    super(message);
  }
}

type Driverish = DriverProvider & Record<string, unknown>;

const LocatorParamsSchema = LocatorWaitForParamsSchema.pick({
  targetId: true,
  selector: true,
  timeoutMs: true,
  runId: true,
  step: true,
  location: true,
  hasPostCondition: true,
});

/** Runs the kernel server until `input` ends. Resolves when every target is closed and the kernel disposed. */
export async function runKernelServer(options: KernelServerOptions): Promise<void> {
  // Library mode keeps its journal in a temporary folder, removed on exit: nothing is written to the caller's folder.
  const scratch = options.library ? mkdtempSync(join(tmpdir(), "tw-kernel-library-")) : undefined;
  const dbPath = scratch ? join(scratch, "journal.db") : resolveJournalPath(options.cwd, options.dbPath);
  const kernel: OttieKernel = scratch ? new OttieKernel() : await createLocalKernel(dbPath, options.cwd);
  if (scratch) await loadConfiguredPlugins(kernel, options.cwd, ["@ottie-ai/secrets-env"]);
  const journal = new Journal(dbPath);
  const journalRpc = createJournalRpcHandler(journal);
  const mask = (text: string) => kernel.masker.maskString(text);
  const targets = new Map<string, OpenTarget>();
  /** Healing per run (ADR-005), when the client configured a lockfile with `run/configure`. */
  const healers = new Map<string, RunHealer>();
  // The project's `modelCallBudget` setting (PH1-T17); library mode has no project, so the default.
  const modelCallBudget =
    (options.library ? undefined : resolveRunScope(options.cwd).modelCallBudget) ?? DEFAULT_MODEL_CALL_BUDGET;
  const webId = options.webDriver ?? "playwright";
  const desktopId = options.desktopDriver ?? "provider-agent-desktop";

  const driverFor = async (kind: "web" | "desktop", id: string, method: string): Promise<Driverish> => {
    let driver = kernel.getDriver(id) as Driverish | undefined;
    if (!driver && options.library) {
      const pkg = LIBRARY_DRIVERS[id];
      if (!pkg) throw new KernelError("DRIVER_UNAVAILABLE", `no ${kind} driver "${id}" is known in library mode`);
      try {
        await loadConfiguredPlugins(kernel, options.cwd, [pkg]);
      } catch {
        throw new KernelError("DRIVER_UNAVAILABLE", `${kind} targets need ${pkg}: npm install ${pkg}`);
      }
      driver = kernel.getDriver(id) as Driverish | undefined;
    }
    if (!driver || typeof driver[method] !== "function") {
      throw new KernelError("DRIVER_UNAVAILABLE", `the "${id}" driver is not loaded: add it to ottie.config.json`);
    }
    return driver;
  };
  const targetOf = (id: string): OpenTarget => {
    const open = targets.get(id);
    if (!open) throw new KernelError("TARGET_NOT_FOUND", `no open target "${id}"`);
    return open;
  };
  const record = async (
    ctx: { runId?: string | undefined; step?: string | undefined; location?: string | undefined },
    event: Record<string, unknown>,
  ) => {
    if (!ctx.runId) return;
    journal.recordEvent(ctx.runId, {
      ...(event as { type: "action.completed" }),
      ...(ctx.step ? { step: ctx.step } : {}),
      ...(ctx.location ? { location: ctx.location } : {}),
    });
  };
  /** Runs a locator operation, recording it as an action event of the run when the client named one. */
  const act = async <T>(
    params: z.infer<typeof LocatorParamsSchema>,
    action: string,
    fn: (locator: ReturnType<typeof createLocator>) => Promise<T>,
  ): Promise<T> => {
    const open = targetOf(params.targetId);
    const healer = params.runId ? healers.get(params.runId) : undefined;
    const step = params.step ? { name: params.step, hasPostCondition: params.hasPostCondition === true } : undefined;
    const locator = createLocator(open.driver, params.targetId, params.selector, {
      ...(healer ? healer.locatorOptions(params.selector, open.driver.id, () => step) : {}),
      ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
    });
    const started = performance.now();
    const base = { target_id: params.targetId, selector: mask(params.selector), action };
    try {
      const value = await fn(locator);
      await record(params, {
        type: "action.completed",
        ...base,
        duration_ms: Number((performance.now() - started).toFixed(2)),
      });
      return value;
    } catch (error) {
      const message = mask(error instanceof Error ? error.message : String(error));
      await record(params, {
        type: "action.failed",
        ...base,
        duration_ms: Number((performance.now() - started).toFixed(2)),
        error: message,
      });
      if (error instanceof LocatorTimeoutError) throw new KernelError("LOCATOR_TIMEOUT", message);
      if (error instanceof StrictModeViolationError) throw new KernelError("STRICT_MODE_VIOLATION", message);
      if (error instanceof KernelError) throw error;
      throw new KernelError("ACTION_FAILED", message);
    }
  };

  const handlers: Record<string, (params: unknown) => Promise<unknown>> = {
    [KERNEL_METHODS.HELLO]: async (p) => {
      KernelHelloParamsSchema.parse(p);
      return {
        protocolVersion: KERNEL_PROTOCOL_VERSION,
        kernelVersion: options.version ?? "0.0.0",
        drivers: kernel.router.list().map((driver) => driver.id),
      };
    },
    [KERNEL_METHODS.RUN_CONFIGURE]: async (p) => {
      const { runId, flowId, lockfile } = RunConfigureParamsSchema.parse(p);
      if (lockfile) {
        const healer = new RunHealer(
          {
            flowPath: resolve(options.cwd, lockfile.flowPath),
            ...(lockfile.environment ? { environment: lockfile.environment } : {}),
            ...(lockfile.update ? { update: true } : {}),
          },
          flowId,
          mask,
          async (event) => {
            journal.recordEvent(runId, event);
          },
        );
        healers.set(runId, healer);
      }
      return { ok: true };
    },
    [KERNEL_METHODS.JOURNAL_STEP_FAILED]: async (p) => {
      const { runId, name, error } = JournalStepFailedParamsSchema.parse(p);
      journal.recordStepError(runId, name, mask(error));
      await healers.get(runId)?.stepEnded(name, false); // pending heals of the step do not count
      return { ok: true };
    },
    [KERNEL_METHODS.JOURNAL_EVENTS]: async (p) => ({
      events: journal.events(JournalEventsParamsSchema.parse(p).runId),
    }),
    [KERNEL_METHODS.TARGET_OPEN_WEB]: async (p) => {
      const { url } = TargetOpenWebParamsSchema.parse(p);
      const driver = await driverFor("web", webId, "openPage");
      const target = (await (driver["openPage"] as (u: string) => Promise<TargetDescriptor>)(url)) as TargetDescriptor;
      targets.set(target.id, {
        driver,
        target,
        close: () => (driver["closePage"] as (id: string) => Promise<void>)(target.id),
      });
      return { targetId: target.id, kind: target.kind, ...(target.title ? { title: target.title } : {}) };
    },
    [KERNEL_METHODS.TARGET_LAUNCH_DESKTOP]: async (p) => {
      const { app, args, env, cwd, timeoutMs, driverId, driverOptions } = TargetLaunchDesktopParamsSchema.parse(p);
      const driver = await driverFor("desktop", driverId ?? desktopId, "launchApp");
      const launch = driver["launchApp"] as (a: string, o: Record<string, unknown>) => Promise<TargetDescriptor>;
      const target = await launch(app, {
        ...driverOptions,
        ...(args ? { args } : {}),
        ...(env ? { env } : {}),
        ...(cwd ? { cwd } : {}),
        ...(timeoutMs ? { timeoutMs } : {}),
      });
      targets.set(target.id, {
        driver,
        target,
        close: () => (driver["closeApp"] as (id: string) => Promise<void>)(target.id),
      });
      return { targetId: target.id, kind: target.kind, ...(target.title ? { title: target.title } : {}) };
    },
    [KERNEL_METHODS.TARGET_CLOSE]: async (p) => {
      const { targetId } = TargetCloseParamsSchema.parse(p);
      const open = targets.get(targetId);
      targets.delete(targetId);
      await open?.close();
      return { ok: true };
    },
    [KERNEL_METHODS.LOCATOR_PERFORM]: async (p) => {
      const params = LocatorPerformParamsSchema.parse(p);
      return act(params, params.action.kind, async (locator) => {
        const result = await locator.perform(params.action);
        if (!result.ok) throw new KernelError("ACTION_FAILED", mask(`${result.error.code}: ${result.error.message}`));
        return result.value !== undefined ? { value: result.value } : {};
      });
    },
    [KERNEL_METHODS.LOCATOR_WAIT_FOR]: async (p) => {
      const params = LocatorWaitForParamsSchema.parse(p);
      return act(params, "waitFor", async (locator) => {
        await locator.waitFor({
          ...(params.state ? { state: params.state } : {}),
          ...(params.hasTextPattern !== undefined
            ? { hasText: new RegExp(params.hasTextPattern) }
            : params.hasText !== undefined
              ? { hasText: params.hasText }
              : {}),
          ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
        });
        return { ok: true };
      });
    },
    [KERNEL_METHODS.LOCATOR_TEXT_CONTENT]: async (p) => {
      const params = LocatorParamsSchema.parse(p);
      return act(params, "read", async (locator) => {
        const node = await locator.resolve();
        return { text: mask(String(node.value ?? node.name ?? "")) };
      });
    },
    [KERNEL_METHODS.AI_GENERATE]: async (p) => {
      const params = AiGenerateParamsSchema.parse(p);
      const request = aiRequest(
        params.kind,
        {
          input: params.input,
          ...(params.instructions !== undefined ? { instructions: params.instructions } : {}),
          ...(params.model !== undefined ? { model: params.model } : {}),
          ...(params.maxOutputTokens !== undefined ? { maxOutputTokens: params.maxOutputTokens } : {}),
        },
        params.schema,
      );
      try {
        return await callModel(
          {
            services: kernel.services,
            mask,
            recordEvent: async (event) => journal.recordEvent(params.runId, event),
            modelCalls: async () => journal.eventSummary(params.runId).model_calls,
            budget: modelCallBudget,
          },
          params.step,
          request,
        );
      } catch (error) {
        if (error instanceof AiProviderMissingError) throw new KernelError("LLM_UNAVAILABLE", error.message);
        if (error instanceof ModelCallBudgetError) throw new KernelError("MODEL_CALL_BUDGET", error.message);
        throw error;
      }
    },
    [KERNEL_METHODS.LOCATOR_COUNT]: async (p) => {
      const params = LocatorParamsSchema.parse(p);
      return { count: await createLocator(targetOf(params.targetId).driver, params.targetId, params.selector).count() };
    },
  };

  /** Healing follows the journal: a completed step accepts its heals, and a run's end writes its lockfile. */
  const afterJournal = async (method: string, params: unknown): Promise<void> => {
    const p = (params ?? {}) as { runId?: string; name?: string };
    const healer = p.runId ? healers.get(p.runId) : undefined;
    if (!healer || !p.runId) return;
    if (method === "journal/stepComplete" && p.name) await healer.stepEnded(p.name, true);
    if (method === "journal/runEnd") {
      healer.finish();
      healers.delete(p.runId);
    }
  };

  const send = (message: unknown) => {
    options.output.write(`${mask(JSON.stringify(message))}\n`);
  };

  const handle = async (line: string): Promise<void> => {
    let request: { id?: unknown; method?: unknown; params?: unknown };
    try {
      request = JSON.parse(line) as typeof request;
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    const id = request.id ?? null;
    if (typeof request.method === "string" && request.method.startsWith("journal/") && !handlers[request.method]) {
      // The plugin protocol's journal methods: one request in, one reply out (already a JSON-RPC reply).
      const reply = journalRpc(request);
      send(reply);
      if (!("error" in reply)) await afterJournal(request.method, request.params);
      return;
    }
    const handler = typeof request.method === "string" ? handlers[request.method] : undefined;
    if (!handler) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${String(request.method)}` } });
      return;
    }
    try {
      send({ jsonrpc: "2.0", id, result: await handler(request.params) });
    } catch (error) {
      const code: KernelErrorCode =
        error instanceof KernelError ? error.code : error instanceof z.ZodError ? "INVALID" : "ACTION_FAILED";
      const message = mask(error instanceof Error ? error.message : String(error));
      send({ jsonrpc: "2.0", id, error: { code: -32000, message, data: { code } } });
    }
  };

  // Requests are handled one at a time, in order: a flow's actions are sequential, and the journal requires it.
  const lines = createInterface({ input: options.input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.trim()) await handle(line);
    }
  } finally {
    for (const open of targets.values()) await open.close().catch(() => undefined);
    targets.clear();
    journal.close();
    await kernel.dispose();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
