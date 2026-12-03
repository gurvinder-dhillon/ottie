// SPDX-License-Identifier: Apache-2.0
// Trace bundles (PH1-T09): a portable directory per run. Every text file is written through the run's secret masker,
// screenshots are only written when the caller has made sure they cannot show a secret, and network entries carry no
// headers, bodies or query values.
//
//   <root>/<run>/manifest.json         format, identity, attempts (steps, captures, timing), summary
//   <root>/<run>/events.jsonl          the run's events (with code locations)
//   <root>/<run>/network.jsonl         web requests: method, URL without query values, status, timing
//   <root>/<run>/a<n>/<i>-<step>/<target>.tree.json | .diff.json | .png

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunEvent, RunEventSummary, RunIdentity } from "@taskwright/protocol";
import type { TreeDiff } from "./diff.js";
import { writeTraceViewer } from "./viewer.js";

export const TRACE_FORMAT = "taskwright-trace/1";

export interface TargetCapture {
  readonly target_id: string;
  readonly target_kind: string;
  /** Bundle-relative paths. */
  readonly tree?: string;
  readonly diff?: string;
  readonly diff_counts?: { readonly added: number; readonly removed: number; readonly changed: number };
  readonly screenshot?: string;
  /** Why no screenshot was taken, e.g. a secret was typed and the driver cannot redact it. */
  readonly screenshot_skipped?: string;
  readonly snapshot_error?: string;
}

export interface TraceStep {
  readonly index: number;
  readonly name: string;
  /** Where the flow called `ctx.step`, as `file:line:column`. */
  readonly location?: string;
  readonly status: "completed" | "failed" | "paused";
  readonly error?: string;
  readonly started_at: string;
  readonly duration_ms: number;
  readonly captures: readonly TargetCapture[];
}

export interface TraceAttempt {
  readonly attempt: number;
  readonly started_at: string;
  ended_at?: string;
  status?: "completed" | "paused" | "failed";
  readonly steps: TraceStep[];
}

export interface TraceManifest {
  readonly format: typeof TRACE_FORMAT;
  readonly run_id: string;
  identity?: RunIdentity;
  /** One entry per time the run was started or resumed in a traced process. */
  readonly attempts: TraceAttempt[];
  summary?: RunEventSummary;
}

/** A heal the run accepted (its step's postCondition passed): the new fingerprint for its lockfile key (PH1-T11). */
export interface TraceHeal {
  readonly step: string;
  readonly lock_key: string;
  readonly target: string;
  readonly strategy: string;
  readonly score?: number;
  /** The healed target's new lockfile fingerprint (masked), for `taskwright fix --apply-heals`. */
  readonly fingerprint: unknown;
}

export interface NetworkEntry {
  readonly ts: string;
  readonly target_id: string;
  readonly method: string;
  /** Origin and path; query parameter names are kept, their values replaced by `*`. */
  readonly url: string;
  readonly resource_type?: string;
  readonly status?: number;
  readonly duration_ms?: number;
  readonly failure?: string;
}

/** A file-system-safe name for a run id or step name (child run ids contain `/`). */
export function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "_";
}

/** Keeps the origin and path of a URL and the names of its query parameters, never their values. */
export function scrubUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const keys = [...new Set(url.searchParams.keys())];
    const query = keys.length > 0 ? `?${keys.map((k) => `${encodeURIComponent(k)}=*`).join("&")}` : "";
    return url.protocol === "data:" ? "data:…" : `${url.origin}${url.pathname}${query}`;
  } catch {
    return "(unparsed url)";
  }
}

export class TraceBundleWriter {
  readonly dir: string;
  readonly manifest: TraceManifest;
  private readonly attempt: TraceAttempt;
  private readonly heals: TraceHeal[];

  /** Opens (or continues) the bundle of `runId` under `root`. Each call starts a new attempt. */
  constructor(
    root: string,
    runId: string,
    private readonly mask: (text: string) => string,
  ) {
    this.dir = join(root, safeName(runId));
    mkdirSync(this.dir, { recursive: true });
    const existing = join(this.dir, "manifest.json");
    this.manifest = existsSync(existing)
      ? (JSON.parse(readFileSync(existing, "utf8")) as TraceManifest)
      : { format: TRACE_FORMAT, run_id: runId, attempts: [] };
    const healsFile = join(this.dir, "heals.json");
    this.heals = existsSync(healsFile) ? (JSON.parse(readFileSync(healsFile, "utf8")) as TraceHeal[]) : [];
    this.attempt = { attempt: this.manifest.attempts.length + 1, started_at: new Date().toISOString(), steps: [] };
    this.manifest.attempts.push(this.attempt);
    this.flushManifest();
  }

  /** The bundle-relative folder for step `index` of this attempt. */
  stepDir(index: number, name: string): string {
    return `a${this.attempt.attempt}/${String(index).padStart(3, "0")}-${safeName(name)}`;
  }

  /** Writes JSON through the masker; returns the bundle-relative path. */
  writeJson(relative: string, value: unknown): string {
    this.write(relative, this.mask(JSON.stringify(value, null, 2)) + "\n");
    return relative;
  }

  /**
   * Writes an image. The caller is responsible for it showing no secret: a screenshot of a target with no secret
   * typed into it, or one its driver redacted (`redactedScreenshots`).
   */
  writeImage(relative: string, bytes: Uint8Array): string {
    this.write(relative, bytes);
    return relative;
  }

  addStep(step: TraceStep): void {
    this.attempt.steps.push(step);
    this.flushManifest();
  }

  /** Records an accepted heal in `heals.json` (rewritten as a whole, so it stays valid JSON). */
  addHeal(heal: TraceHeal): void {
    this.heals.push(heal);
    this.write("heals.json", this.mask(JSON.stringify(this.heals, null, 2)) + "\n");
  }

  appendNetwork(entry: NetworkEntry): void {
    appendFileSync(join(this.dir, "network.jsonl"), this.mask(JSON.stringify(entry)) + "\n");
  }

  /** Ends the attempt: writes the run's events and summary, already masked by the journal and masked again here. */
  finish(
    status: NonNullable<TraceAttempt["status"]>,
    events: readonly RunEvent[],
    summary: RunEventSummary,
    identity?: RunIdentity,
  ): void {
    this.attempt.ended_at = new Date().toISOString();
    this.attempt.status = status;
    this.manifest.summary = summary;
    if (identity) this.manifest.identity = identity;
    this.write("events.jsonl", events.map((e) => this.mask(JSON.stringify(e))).join("\n") + "\n");
    this.flushManifest();
    // Every finished attempt refreshes the bundle's viewer page (PH1-T10); a viewer failure never fails the run.
    try {
      writeTraceViewer(this.dir);
    } catch {
      // the bundle stays complete without it; `taskwright trace <run-id>` can write it again
    }
  }

  private flushManifest(): void {
    this.write("manifest.json", this.mask(JSON.stringify(this.manifest, null, 2)) + "\n");
  }

  private write(relative: string, data: string | Uint8Array): void {
    const full = join(this.dir, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
}

export interface TraceBundle {
  readonly dir: string;
  readonly manifest: TraceManifest;
  readonly events: RunEvent[];
  readonly network: NetworkEntry[];
  /** Heals the run accepted, across attempts. */
  readonly heals: TraceHeal[];
}

function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

/** Reads a bundle written by `TraceBundleWriter`. */
export function readTraceBundle(dir: string): TraceBundle {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as TraceManifest;
  if (manifest.format !== TRACE_FORMAT) throw new Error(`${dir} is not a ${TRACE_FORMAT} bundle`);
  return {
    dir,
    manifest,
    events: readJsonl<RunEvent>(join(dir, "events.jsonl")),
    network: readJsonl<NetworkEntry>(join(dir, "network.jsonl")),
    heals: existsSync(join(dir, "heals.json"))
      ? (JSON.parse(readFileSync(join(dir, "heals.json"), "utf8")) as TraceHeal[])
      : [],
  };
}

/** Reads a step's tree diff from a bundle. */
export function readTreeDiff(bundleDir: string, relative: string): TreeDiff {
  return JSON.parse(readFileSync(join(bundleDir, relative), "utf8")) as TreeDiff;
}
