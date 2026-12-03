// SPDX-License-Identifier: Apache-2.0
// Records a run's trace bundle (PH1-T09): after each step that ran, the tree, a diff against the previous capture and
// a screenshot of every target the run has open; web requests as metadata only. Tracing never fails a run: capture
// errors are written into the bundle instead.

import { performance } from "node:perf_hooks";
import type { DriverProvider, RunIdentity, TargetDescriptor } from "@taskwright/protocol";
import type { ExecutorService } from "@taskwright/journal";
import { TraceBundleWriter, diffTrees, safeName, scrubUrl, toTraceNode } from "@taskwright/trace";
import type { TargetCapture, TraceHeal, TraceNode, TraceStep } from "@taskwright/trace";

export interface TraceOptions {
  /** Folder that holds one bundle per run, e.g. `.taskwright/traces`. */
  readonly dir: string;
  /** Code locations are written relative to this folder (default: the working directory). */
  readonly root?: string;
  /** Record each open target's UI tree and its diff after every step (default true). */
  readonly snapshots?: boolean;
  /**
   * Take a screenshot of each open target after every step (default true). A target a secret was typed into is only
   * captured when its driver can redact the field (`redactedScreenshots`); otherwise the skip is recorded.
   */
  readonly screenshots?: boolean;
  /** Record web requests: method, URL without query values, status and timing; never headers or bodies (default true). */
  readonly network?: boolean;
}

interface Tracked {
  readonly driver: DriverProvider;
  readonly target: TargetDescriptor;
  secretTyped: boolean;
  last?: TraceNode;
}

/** The parts of a Playwright request the trace reads (duck-typed: the SDK does not depend on Playwright). */
interface RequestLike {
  method(): string;
  url(): string;
  resourceType(): string;
  failure(): { errorText: string } | null;
  timing(): { responseEnd: number; startTime: number };
  response(): Promise<{ status(): number } | null>;
}

/** @internal */
export class RunTracer {
  private readonly writer: TraceBundleWriter;
  private readonly targets = new Map<string, Tracked>();
  private index = 0;

  constructor(
    private readonly options: TraceOptions,
    runId: string,
    private readonly mask: (text: string) => string,
  ) {
    this.writer = new TraceBundleWriter(options.dir, runId, mask);
  }

  get dir(): string {
    return this.writer.dir;
  }

  /** Whether web pages should be opened blank and then navigated, so the first request is recorded too. */
  get recordsNetwork(): boolean {
    return this.options.network !== false;
  }

  /** Starts tracing a target the run opened; returns a function that stops it (call it when the target closes). */
  track(driver: DriverProvider, target: TargetDescriptor, page?: unknown): () => void {
    this.targets.set(target.id, { driver, target, secretTyped: false });
    if (this.options.network !== false && page) this.recordNetwork(page, target.id);
    return () => this.targets.delete(target.id);
  }

  /** Records an accepted heal, with its new fingerprint, for `taskwright fix --apply-heals`. */
  healAccepted(heal: TraceHeal): void {
    this.writer.addHeal(heal);
  }

  /** The run typed a secret reference into `targetId`: later screenshots of it must be redacted or skipped. */
  secretTyped(targetId: string): void {
    const tracked = this.targets.get(targetId);
    if (tracked) tracked.secretTyped = true;
  }

  /** Called after a step's body ran (whatever its outcome). */
  async stepEnded(
    name: string,
    location: string | undefined,
    startedAt: Date,
    startedPerf: number,
    status: TraceStep["status"],
    error?: string,
  ): Promise<void> {
    const index = this.index++;
    const durationMs = Number((performance.now() - startedPerf).toFixed(2));
    const dir = this.writer.stepDir(index, name);
    const captures: TargetCapture[] = [];
    for (const tracked of this.targets.values()) captures.push(await this.capture(dir, tracked));
    this.writer.addStep({
      index,
      name,
      ...(location ? { location } : {}),
      status,
      ...(error ? { error: this.mask(error) } : {}),
      started_at: startedAt.toISOString(),
      duration_ms: durationMs,
      captures,
    });
  }

  async finish(
    status: "completed" | "paused" | "failed",
    executor: ExecutorService,
    runId: string,
    identity: RunIdentity,
  ): Promise<void> {
    const [events, summary] = await Promise.all([executor.events(runId), executor.eventSummary(runId)]);
    this.writer.finish(status, events, summary, identity);
  }

  private async capture(dir: string, tracked: Tracked): Promise<TargetCapture> {
    const { driver, target } = tracked;
    const file = `${dir}/${safeName(target.id)}`;
    const base = { target_id: target.id, target_kind: target.kind };
    let out: TargetCapture = base;
    if (this.options.snapshots !== false) {
      try {
        const tree = toTraceNode((await driver.snapshot(target.id)).root);
        const diff = diffTrees(tracked.last, tree);
        tracked.last = tree;
        out = {
          ...out,
          tree: this.writer.writeJson(`${file}.tree.json`, tree),
          diff: this.writer.writeJson(`${file}.diff.json`, diff),
          diff_counts: { added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length },
        };
      } catch (error) {
        out = { ...out, snapshot_error: this.mask(error instanceof Error ? error.message : String(error)) };
      }
    }
    if (this.options.screenshots !== false) out = { ...out, ...(await this.screenshot(file, tracked)) };
    return out;
  }

  private async screenshot(file: string, { driver, target, secretTyped }: Tracked): Promise<Partial<TargetCapture>> {
    if (!driver.capabilities.screenshots || !driver.captureScreenshot) {
      return { screenshot_skipped: "the driver does not take screenshots" };
    }
    const redacts = driver.capabilities.redactedScreenshots === true;
    // Threat Model T1: never write a screenshot that could show a secret the run typed.
    if (secretTyped && !redacts) {
      return { screenshot_skipped: "a secret was typed into this target and its driver cannot redact screenshots" };
    }
    try {
      const png = await driver.captureScreenshot(target.id, undefined, redacts ? { redactSensitive: true } : undefined);
      return { screenshot: this.writer.writeImage(`${file}.png`, png) };
    } catch (error) {
      return { screenshot_skipped: this.mask(error instanceof Error ? error.message : String(error)) };
    }
  }

  private recordNetwork(page: unknown, targetId: string): void {
    const on = (page as { on?: (event: string, fn: (request: RequestLike) => void) => void }).on;
    if (typeof on !== "function") return;
    const record = async (request: RequestLike, failed: boolean) => {
      try {
        const timing = request.timing();
        const response = failed ? null : await request.response();
        const duration = timing.responseEnd > 0 ? Number(timing.responseEnd.toFixed(2)) : undefined;
        this.writer.appendNetwork({
          ts: new Date().toISOString(),
          target_id: targetId,
          method: request.method(),
          url: scrubUrl(request.url()),
          resource_type: request.resourceType(),
          ...(response ? { status: response.status() } : {}),
          ...(duration !== undefined ? { duration_ms: duration } : {}),
          ...(failed ? { failure: request.failure()?.errorText ?? "failed" } : {}),
        });
      } catch {
        // the page closed while the request finished: nothing to record
      }
    };
    on.call(page, "requestfinished", (request) => void record(request, false));
    on.call(page, "requestfailed", (request) => void record(request, true));
  }
}
