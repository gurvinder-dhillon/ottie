import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import {
  ActionResultSchema,
  DriverCanHandleResultSchema,
  DriverCaptureScreenshotResultSchema,
  DriverListTargetsResultSchema,
  DriverQueryResultSchema,
  JSON_RPC_VERSION,
  JsonRpcResponseSchema,
  PROTOCOL_METHODS,
  PROTOCOL_VERSION,
  PluginHandshakeResultSchema,
  SecretsResolveResultSchema,
  ServiceCallResultSchema,
  SnapshotResultSchema,
} from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  HookName,
  ParsedSelector,
  PluginActionEvent,
  PluginConfigEntry,
  PluginHookContext,
  PluginHooks,
  PluginManifest,
  Rect,
  ScreenshotOptions,
  SecretStoreProvider,
  ServiceDefinition,
  ServiceImplementation,
  SnapshotOptions,
  SnapshotResult,
  TargetDescriptor,
  UiNode,
} from "@taskwright/protocol";
import { PluginVersionMismatchError } from "./checksum.js";
import { DisposalStack } from "./disposal.js";
import { terminateProcessTree, terminateProcessTreeSync } from "./process-tree.js";

export interface StdioHostOptions {
  cwd?: string;
  requestTimeoutMs?: number;
  shutdownGraceMs?: number;
  /** Optional abort signal to cancel an in-flight spawn/handshake cleanly. */
  signal?: AbortSignal;
  /** Optional callback invoked immediately after the child process is spawned (before handshake). */
  onSpawn?: (pid: number) => void;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: NodeJS.Timeout;
}

export class StdioPluginError extends Error {
  constructor(
    public readonly pluginId: string,
    message: string,
    public readonly code?: number,
  ) {
    super(`Stdio plugin "${pluginId}": ${message}`);
    this.name = "StdioPluginError";
  }
}

/**
 * Hosts an out-of-process Taskwright plugin speaking newline-delimited
 * JSON-RPC 2.0 over stdio (ADR-003).
 */
export class StdioPluginHost implements AsyncDisposable {
  readonly manifest: PluginManifest;
  readonly driver?: DriverProvider;
  readonly hooks?: PluginHooks;
  readonly secrets?: SecretStoreProvider;
  readonly services: readonly ServiceDefinition[];
  readonly activities: readonly never[] = [];
  readonly pid: number;

  private readonly child: ChildProcessWithoutNullStreams;
  private readonly stack = new DisposalStack();
  private readonly pending: Map<number, PendingRpc>;
  private readonly stderrChunks: string[];
  private nextId = 1;
  private readonly requestTimeoutMs: number;
  private readonly shutdownGraceMs: number;
  private closed = false;
  private readonly exitHandler: () => void;

  private constructor(
    private readonly pluginId: string,
    child: ChildProcessWithoutNullStreams,
    manifest: PluginManifest,
    opts: StdioHostOptions,
    pending: Map<number, PendingRpc>,
    stderrChunks: string[],
    rl: ReturnType<typeof createInterface>,
    exitHandler: () => void,
  ) {
    this.child = child;
    this.pid = child.pid ?? -1;
    this.manifest = manifest;
    this.pending = pending;
    this.stderrChunks = stderrChunks;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 15_000;
    this.shutdownGraceMs = opts.shutdownGraceMs ?? 1_500;
    this.exitHandler = exitHandler;

    this.stack.defer(() => {
      rl.close();
    });

    if (manifest.provides.driver) {
      this.driver = this.createDriverProxy(manifest.provides.driver);
    }

    if (manifest.provides.hooks && manifest.provides.hooks.length > 0) {
      this.hooks = this.createHooksProxy(manifest.provides.hooks);
    }

    // Each declared service method becomes one `service/call` RPC (ADR-006).
    this.services = (manifest.provides.services ?? []).map((descriptor) => {
      const implementation: ServiceImplementation = {};
      for (const method of descriptor.methods) {
        implementation[method] = async (...args: unknown[]) => {
          const raw = await this.call(PROTOCOL_METHODS.SERVICE_CALL, { service: descriptor.name, method, args });
          return ServiceCallResultSchema.parse(raw).value;
        };
      }
      return { descriptor, implementation };
    });

    if (manifest.provides.secrets) {
      this.secrets = {
        resolve: async (name: string): Promise<string> => {
          const raw = await this.call(PROTOCOL_METHODS.SECRETS_RESOLVE, {
            name,
          });
          return SecretsResolveResultSchema.parse(raw).value;
        },
      };
    }
  }

  static async spawn(entry: PluginConfigEntry, opts: StdioHostOptions = {}): Promise<StdioPluginHost> {
    const child = spawn(entry.entry, entry.args ?? [], {
      cwd: opts.cwd,
      env: { ...process.env, ...entry.env },
      stdio: ["pipe", "pipe", "pipe"],
      // Own process group on POSIX so terminateProcessTree kills child + grandchildren.
      detached: process.platform !== "win32",
    });

    if (!child.pid) {
      throw new StdioPluginError(entry.id, "Failed to spawn child process");
    }

    const childPid = child.pid;
    // Register last-resort cleanup immediately on spawn so an exit during handshake
    // never orphans the detached process group (PH1-T32).
    const exitHandler = (): void => {
      terminateProcessTreeSync(childPid);
    };
    process.on("exit", exitHandler);
    opts.onSpawn?.(childPid);

    if (opts.signal?.aborted) {
      await terminateProcessTree(childPid, opts.shutdownGraceMs ?? 1_500);
      process.off("exit", exitHandler);
      throw new StdioPluginError(entry.id, "Spawn aborted before handshake");
    }

    const stderrChunks: string[] = [];
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderrChunks.length < 100) {
        stderrChunks.push(chunk);
      }
    });

    // Perform handshake before constructing the full host instance.
    const requestTimeoutMs = opts.requestTimeoutMs ?? 15_000;
    const pending = new Map<number, PendingRpc>();

    const dispatchLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(trimmed);
      } catch {
        return;
      }
      const parsed = JsonRpcResponseSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return;
      }
      const resp = parsed.data;
      if (typeof resp.id !== "number") {
        return;
      }

      const inflight = pending.get(resp.id);
      if (!inflight) {
        return;
      }
      pending.delete(resp.id);
      clearTimeout(inflight.timer);

      if ("error" in resp) {
        inflight.reject(new StdioPluginError(entry.id, resp.error.message, resp.error.code));
      } else {
        inflight.resolve(resp.result);
      }
    };

    const rl = createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    rl.on("line", dispatchLine);

    const rejectAllPending = (reason: Error): void => {
      for (const [, req] of pending) {
        clearTimeout(req.timer);
        req.reject(reason);
      }
      pending.clear();
    };

    child.on("exit", (code, signal) => {
      const stderrSummary = stderrChunks.join("").trim();
      const detail = stderrSummary ? ` (stderr: ${stderrSummary})` : "";
      rejectAllPending(
        new StdioPluginError(
          entry.id,
          `Process exited unexpectedly (code=${String(code)}, signal=${String(signal)})${detail}`,
        ),
      );
    });

    child.on("error", (err) => {
      rejectAllPending(new StdioPluginError(entry.id, err.message));
    });

    let manifest: PluginManifest;
    let onAbort: (() => void) | undefined;
    try {
      const handshakeRaw = await new Promise<unknown>((resolve, reject) => {
        const id = 0;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new StdioPluginError(entry.id, `Handshake timed out after ${requestTimeoutMs}ms`));
        }, requestTimeoutMs);

        pending.set(id, { resolve, reject, timer });

        if (opts.signal) {
          onAbort = () => {
            const inflight = pending.get(id);
            if (inflight) {
              pending.delete(id);
              clearTimeout(inflight.timer);
              inflight.reject(new StdioPluginError(entry.id, "Handshake aborted"));
            }
          };
          if (opts.signal.aborted) {
            onAbort();
            return;
          }
          opts.signal.addEventListener("abort", onAbort, { once: true });
        }

        const payload = JSON.stringify({
          jsonrpc: JSON_RPC_VERSION,
          id,
          method: PROTOCOL_METHODS.PLUGIN_HANDSHAKE,
          params: { hostProtocolVersion: PROTOCOL_VERSION },
        });
        child.stdin.write(`${payload}\n`);
      });

      const parsedHandshake = PluginHandshakeResultSchema.parse(handshakeRaw);
      manifest = parsedHandshake.manifest;

      if (manifest.id !== entry.id) {
        throw new StdioPluginError(entry.id, `Manifest id "${manifest.id}" does not match configured id "${entry.id}"`);
      }
      if (manifest.version !== entry.version) {
        throw new PluginVersionMismatchError(entry.id, entry.version, manifest.version);
      }
    } catch (err) {
      rl.close();
      await terminateProcessTree(childPid, opts.shutdownGraceMs ?? 1_500);
      process.off("exit", exitHandler);
      throw err;
    } finally {
      if (opts.signal && onAbort) {
        opts.signal.removeEventListener("abort", onAbort);
      }
    }

    return new StdioPluginHost(entry.id, child, manifest, opts, pending, stderrChunks, rl, exitHandler);
  }

  get stderr(): string {
    return this.stderrChunks.join("");
  }

  private call(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new StdioPluginError(this.pluginId, "Host is already closed"));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new StdioPluginError(this.pluginId, `RPC "${method}" timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      const message = JSON.stringify({
        jsonrpc: JSON_RPC_VERSION,
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });

      this.child.stdin.write(`${message}\n`, (err) => {
        if (err) {
          const inflight = this.pending.get(id);
          if (inflight) {
            this.pending.delete(id);
            clearTimeout(inflight.timer);
            inflight.reject(new StdioPluginError(this.pluginId, err.message));
          }
        }
      });
    });
  }

  private createDriverProxy(descriptor: NonNullable<PluginManifest["provides"]["driver"]>): DriverProvider {
    const provider: DriverProvider = {
      id: descriptor.id,
      capabilities: descriptor.capabilities,

      canHandle: async (target: TargetDescriptor): Promise<number> => {
        const raw = await this.call(PROTOCOL_METHODS.DRIVER_CAN_HANDLE, {
          target,
        });
        return DriverCanHandleResultSchema.parse(raw).score;
      },

      listTargets: async (): Promise<TargetDescriptor[]> => {
        const raw = await this.call(PROTOCOL_METHODS.DRIVER_LIST_TARGETS, {});
        return DriverListTargetsResultSchema.parse(raw).targets;
      },

      snapshot: async (targetId: string, opts?: SnapshotOptions): Promise<SnapshotResult> => {
        const raw = await this.call(PROTOCOL_METHODS.DRIVER_SNAPSHOT, {
          targetId,
          ...(opts !== undefined ? { opts } : {}),
        });
        return SnapshotResultSchema.parse(raw);
      },

      perform: async (targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> => {
        const raw = await this.call(PROTOCOL_METHODS.DRIVER_PERFORM, {
          targetId,
          ref,
          action,
        });
        return ActionResultSchema.parse(raw);
      },

      dispose: async (): Promise<void> => {
        await this.dispose();
      },
    };

    if (descriptor.capabilities.nativeQueryPushdown) {
      provider.query = async (targetId: string, parsedSelector: ParsedSelector): Promise<UiNode[]> => {
        const raw = await this.call(PROTOCOL_METHODS.DRIVER_QUERY, {
          targetId,
          parsedSelector,
        });
        return DriverQueryResultSchema.parse(raw).nodes;
      };
    }

    if (descriptor.capabilities.screenshots) {
      provider.captureScreenshot = async (
        targetId: string,
        region?: Rect,
        options?: ScreenshotOptions,
      ): Promise<Uint8Array> => {
        const raw = await this.call(PROTOCOL_METHODS.DRIVER_CAPTURE_SCREENSHOT, {
          targetId,
          ...(region !== undefined ? { region } : {}),
          ...(options?.redactSensitive !== undefined ? { redactSensitive: options.redactSensitive } : {}),
        });
        const parsed = DriverCaptureScreenshotResultSchema.parse(raw);
        return Buffer.from(parsed.dataBase64, "base64");
      };
    }

    return provider;
  }

  private createHooksProxy(hookNames: HookName[]): PluginHooks {
    const hooks: PluginHooks = {};

    if (hookNames.includes("beforeAction")) {
      hooks.beforeAction = async (ctx: PluginHookContext, event: PluginActionEvent) => {
        await this.call(PROTOCOL_METHODS.HOOKS_INVOKE, {
          hook: "beforeAction",
          runId: ctx.runId,
          ...(ctx.stepId !== undefined ? { stepId: ctx.stepId } : {}),
          targetId: ctx.targetId,
          payload: { event },
        });
      };
    }

    if (hookNames.includes("afterAction")) {
      hooks.afterAction = async (ctx: PluginHookContext, event: PluginActionEvent, result: ActionResult) => {
        await this.call(PROTOCOL_METHODS.HOOKS_INVOKE, {
          hook: "afterAction",
          runId: ctx.runId,
          ...(ctx.stepId !== undefined ? { stepId: ctx.stepId } : {}),
          targetId: ctx.targetId,
          payload: { event, result },
        });
      };
    }

    if (hookNames.includes("onTargetNotFound")) {
      hooks.onTargetNotFound = async (ctx: PluginHookContext, selector: ParsedSelector) => {
        await this.call(PROTOCOL_METHODS.HOOKS_INVOKE, {
          hook: "onTargetNotFound",
          runId: ctx.runId,
          ...(ctx.stepId !== undefined ? { stepId: ctx.stepId } : {}),
          targetId: ctx.targetId,
          payload: { selector },
        });
      };
    }

    return hooks;
  }

  async dispose(): Promise<void> {
    if (this.closed) {
      return;
    }

    // Attempt graceful JSON-RPC shutdown first, with a short timeout.
    try {
      await Promise.race([
        this.call(PROTOCOL_METHODS.PLUGIN_SHUTDOWN, { reason: "dispose" }),
        new Promise((resolve) => setTimeout(resolve, 300)),
      ]);
    } catch {
      // Ignore shutdown RPC errors; process tree kill below is authoritative.
    }

    this.closed = true;
    process.off("exit", this.exitHandler);

    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new StdioPluginError(this.pluginId, "Host disposed"));
    }
    this.pending.clear();

    try {
      this.child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }

    if (this.pid > 0) {
      await terminateProcessTree(this.pid, this.shutdownGraceMs);
    }

    await this.stack.dispose();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}
