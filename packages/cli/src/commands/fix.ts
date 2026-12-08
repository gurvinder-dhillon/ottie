// SPDX-License-Identifier: Apache-2.0
// `ottie fix <run-id>` (PH1-T11): what a person or coding agent needs to repair a failed run, without re-running
// it. From the journal and the run's trace bundle it rebuilds the failing screen, names the failed action and the line
// of the flow that called it, and ranks the elements on that screen that the broken selector most likely meant, using
// the lockfile fingerprint (healing rungs 1 and 2) when there is one. `--apply-heals` writes the heals the run accepted
// into the lockfile working copy; `--retry` re-runs the run after the code was patched (completed steps replay).
// `--confirm-not-done` and `--confirm-done` resolve a paused run after a person checked the target system (#222).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Journal } from "@ottie-ai/journal";
import type { Json } from "@ottie-ai/journal";
import {
  findByStructure,
  loadLockfile,
  lockfileKey,
  lockfilePathForFlow,
  matchFingerprint,
  rankByStructure,
  saveLockfile,
  textSimilarity,
  createLockfileSession,
} from "@ottie-ai/lockfile";
import type { LockfileFingerprint } from "@ottie-ai/lockfile";
import { parseSelector } from "@ottie-ai/locators";
import type { RunEvent, UiNode } from "@ottie-ai/protocol";
import { targetName } from "@ottie-ai/sdk";
import { readTraceBundle, safeName } from "@ottie-ai/trace";
import type { TraceBundle, TraceNode } from "@ottie-ai/trace";
import { resolveJournalPath } from "../config.js";
import { traceDirFor } from "./run.js";

export interface FixCandidate {
  /** A selector for this element, to put in the flow instead of the broken one. */
  readonly selector: string;
  readonly role: string;
  readonly name?: string;
  readonly automationId?: string;
  /** How it was found: a rung 1 clue, `structural-diff`, or `similar-name` (no fingerprint). */
  readonly strategy: string;
  readonly score?: number;
  /** Whether healing could use it automatically (rungs 1 and 2 accept it). */
  readonly healable: boolean;
}

export interface FixDiagnosis {
  readonly runId: string;
  readonly status: string;
  readonly flowId?: string;
  readonly step?: string;
  readonly error?: string;
  /** The step a paused run waits at, for a person to resolve. */
  readonly pausedStep?: string;
  /** The input the run was started with (journaled as `$input`): the page or app it ran against, for a fresh look. */
  readonly input?: unknown;
  readonly failedAction?: {
    readonly action?: string;
    readonly selector?: string;
    /** The flow's line that called the action, `file:line:column`. */
    readonly location?: string;
    readonly targetId?: string;
    readonly errorCode?: string;
  };
  /** The trace bundle, and the failing screen's tree in it (bundle-relative). */
  readonly trace?: { readonly dir: string; readonly screen?: string };
  readonly lockKey?: string;
  readonly fingerprint?: LockfileFingerprint;
  readonly candidates: readonly FixCandidate[];
  /** Heals the run made: accepted ones can be written with `--apply-heals`; skipped ones need a postCondition. */
  readonly heals: { readonly accepted: number; readonly skipped: readonly RunEvent[] };
  /** What to do next, in plain words. */
  readonly hints: readonly string[];
}

export interface FixOptions {
  readonly cwd: string;
  readonly runId: string;
  readonly dbPath?: string;
  /** The flow file, to find its lockfile (ADR-005). */
  readonly flowFile?: string;
}

function quote(text: string): string {
  return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** A selector a person would write for this element: its automation id, else its role and name. */
export function suggestSelector(node: {
  role: string;
  name?: string | undefined;
  automationId?: string | undefined;
}): string {
  if (node.automationId) return `id=${node.automationId}`;
  return node.name ? `role=${node.role}[name=${quote(node.name)}]` : `role=${node.role}`;
}

/** Trace trees carry no refs; give every node a stable one so the healing matchers can work on it. */
function toUiNode(node: TraceNode, path = "0"): UiNode {
  const children = node.children?.map((child, i) => toUiNode(child, `${path}.${i}`));
  return {
    ref: `@trace:${path}`,
    role: node.role as UiNode["role"],
    ...(node.name !== undefined ? { name: node.name } : {}),
    ...(node.value !== undefined ? { value: node.value } : {}),
    ...(node.automationId !== undefined ? { automationId: node.automationId } : {}),
    states: node.states,
    hasChildren: (children?.length ?? 0) > 0,
    ...(children ? { children } : {}),
  };
}

function flatten(node: UiNode): UiNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)];
}

function candidate(node: UiNode, strategy: string, healable: boolean, score?: number): FixCandidate {
  return {
    selector: suggestSelector(node),
    role: node.role,
    ...(node.name ? { name: node.name } : {}),
    ...(node.automationId ? { automationId: node.automationId } : {}),
    strategy,
    ...(score !== undefined ? { score } : {}),
    healable,
  };
}

/** Elements the broken selector most likely meant, best first (at most five). */
function rankCandidates(
  screen: UiNode,
  selector: string | undefined,
  fingerprint?: LockfileFingerprint,
): FixCandidate[] {
  const out: FixCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: FixCandidate, ref: string) => {
    if (seen.has(ref) || out.length >= 5) return;
    seen.add(ref);
    out.push(c);
  };
  if (fingerprint) {
    const exact = matchFingerprint(screen, fingerprint);
    if (exact && exact !== "ambiguous") add(candidate(exact.node, exact.strategy, true), exact.node.ref);
    const structural = findByStructure(screen, fingerprint);
    for (const ranked of rankByStructure(screen, fingerprint).slice(0, 5)) {
      const healable = structural?.node.ref === ranked.node.ref;
      add(candidate(ranked.node, "structural-diff", healable, ranked.score), ranked.node.ref);
    }
    return out;
  }
  // No fingerprint: same role as the selector asked for, ranked by how close the name or id is.
  let wanted: { role?: string; name?: string; id?: string } = {};
  try {
    const last = selector ? parseSelector(selector).segments.at(-1) : undefined;
    wanted = {
      ...(last?.role ? { role: last.role } : {}),
      ...(last?.name ? { name: last.name } : {}),
      ...(last?.automationId ? { id: last.automationId } : {}),
    };
  } catch {
    // an unparsable selector: rank every interactive node
  }
  const target = wanted.name ?? wanted.id ?? "";
  flatten(screen)
    .filter((n) =>
      wanted.role ? n.role === wanted.role : n.role !== "window" && n.role !== "text" && n.role !== "custom",
    )
    .map((n) => ({
      n,
      score: Math.max(textSimilarity(target, n.name ?? ""), textSimilarity(target, n.automationId ?? "")),
    }))
    .filter((x) => x.score > 0.2)
    .sort((a, b) => b.score - a.score)
    .forEach((x) => add(candidate(x.n, "similar-name", false, Number(x.score.toFixed(3))), x.n.ref));
  return out;
}

function bundleFor(cwd: string, runId: string, dbPath?: string): TraceBundle | undefined {
  const dir = join(traceDirFor(cwd, dbPath), safeName(runId));
  return existsSync(join(dir, "manifest.json")) ? readTraceBundle(dir) : undefined;
}

/** Diagnoses a run: what failed, where in the flow, what the screen looked like, and what the selector probably meant. */
export function diagnoseRun(options: FixOptions): FixDiagnosis {
  const dbFile = resolveJournalPath(options.cwd, options.dbPath);
  if (!existsSync(dbFile)) throw new Error(`no journal at ${dbFile}`);
  const journal = new Journal(dbFile);
  let run;
  let events: RunEvent[];
  let input: unknown;
  try {
    run = journal.getRun(options.runId);
    if (!run) throw new Error(`run "${options.runId}" not found`);
    events = journal.events(options.runId);
    input = journal.stepResult(options.runId, "$input");
  } finally {
    journal.close();
  }

  const hints: string[] = [];
  const failedAction = [...events].reverse().find((e) => e.type === "action.failed");
  const failedStep = [...events].reverse().find((e) => e.type === "step.failed" || e.type === "step.paused")?.step;
  const step = failedAction?.step ?? failedStep;
  const skipped = events.filter((e) => e.type === "heal.skipped");
  const bundle = bundleFor(options.cwd, options.runId, options.dbPath);

  // The failing screen: the trace's capture of the failed action's target, after the failed step.
  let screenPath: string | undefined;
  let screen: UiNode | undefined;
  if (bundle) {
    const attempt = bundle.manifest.attempts.at(-1);
    const captured = [...(attempt?.steps ?? [])].reverse().find((s) => s.name === step && s.status !== "completed");
    const capture =
      captured?.captures.find((c) => c.target_id === failedAction?.target_id && c.tree) ??
      captured?.captures.find((c) => c.tree);
    if (capture?.tree) {
      screenPath = capture.tree;
      screen = toUiNode(JSON.parse(readFileSync(join(bundle.dir, capture.tree), "utf8")) as TraceNode);
    }
  } else if (run.status !== "completed") {
    hints.push("No trace bundle for this run: run it again with `ottie run --trace` to see the failing screen.");
  }

  // The lockfile fingerprint of the broken target, if the flow has one.
  let fingerprint: LockfileFingerprint | undefined;
  let lockKey: string | undefined;
  if (step && failedAction?.selector) {
    const target = targetName(failedAction.selector);
    lockKey = lockfileKey(step, target);
    if (options.flowFile) {
      const flowPath = resolve(options.cwd, options.flowFile);
      fingerprint = loadLockfile(flowPath)?.entries[lockKey];
    }
  }
  const candidates = screen ? rankCandidates(screen, failedAction?.selector, fingerprint) : [];

  if (failedAction?.selector) {
    const best = candidates[0];
    if (best) {
      hints.push(
        `Replace the selector ${failedAction.selector} at ${failedAction.location ?? "its call"} with ${best.selector}, ` +
          "then re-run with `ottie fix <run-id> --retry --flow <file>`.",
      );
    } else if (screen) {
      hints.push(`Nothing on the failing screen resembles ${failedAction.selector}: the element may be gone.`);
    }
  }
  if (skipped.length > 0) {
    hints.push(
      `Healing found the element but did not use it, because step "${skipped[0]?.step}" has no postCondition. ` +
        "Add one and the next run heals this itself.",
    );
  }
  if (bundle && bundle.heals.length > 0) {
    hints.push(
      `The run accepted ${bundle.heals.length} heal(s): write them to the lockfile with \`--apply-heals --flow <file>\`.`,
    );
  }
  if (run.status === "paused" && run.pausedStep) {
    hints.push(
      `The run is paused at step "${run.pausedStep}": it must not repeat, and Ottie cannot tell whether it happened. ` +
        "Ask the user to check the target system. Only after they confirm, record it with `--confirm-done <json>` " +
        "(it happened) or `--confirm-not-done` (it did not, so it may run again), then `--retry`.",
    );
  }
  if (!options.flowFile && failedAction?.selector) {
    hints.push("Pass `--flow <file>` to compare with the flow's lockfile fingerprint.");
  }

  return {
    runId: options.runId,
    status: run.status,
    ...(run.identity ? { flowId: run.identity.flow.id } : {}),
    ...(step ? { step } : {}),
    ...(run.reason ? { error: run.reason } : {}),
    ...(run.status === "paused" && run.pausedStep ? { pausedStep: run.pausedStep } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(failedAction
      ? {
          failedAction: {
            ...(failedAction.action ? { action: failedAction.action } : {}),
            ...(failedAction.selector ? { selector: failedAction.selector } : {}),
            ...(failedAction.location ? { location: failedAction.location } : {}),
            ...(failedAction.target_id ? { targetId: failedAction.target_id } : {}),
            ...(failedAction.error_code ? { errorCode: failedAction.error_code } : {}),
          },
        }
      : {}),
    ...(bundle ? { trace: { dir: bundle.dir, ...(screenPath ? { screen: screenPath } : {}) } } : {}),
    ...(lockKey ? { lockKey } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    candidates,
    heals: { accepted: bundle?.heals.length ?? 0, skipped },
    hints,
  };
}

/** Writes the heals a run accepted into the flow's lockfile working copy (ADR-005 §7: local, reviewed as a diff). */
export function applyHeals(options: FixOptions & { readonly flowFile: string }): {
  readonly path: string;
  readonly applied: readonly string[];
} {
  const bundle = bundleFor(options.cwd, options.runId, options.dbPath);
  if (!bundle)
    throw new Error(`no trace bundle for run "${options.runId}": heals are only kept when it ran with --trace`);
  const flowPath = resolve(options.cwd, options.flowFile);
  const initial = loadLockfile(flowPath);
  if (!initial) throw new Error(`no lockfile at ${lockfilePathForFlow(flowPath)}`);
  const session = createLockfileSession({ flowId: initial.flowId, initial });
  const applied: string[] = [];
  for (const heal of bundle.heals) {
    session.put(heal.step, heal.target, heal.fingerprint as LockfileFingerprint);
    applied.push(lockfileKey(heal.step, heal.target));
  }
  return { path: saveLockfile(flowPath, session.toLockfile()), applied };
}

/**
 * Resolves a paused run once a person checked the target system (ADR-004): `{ done: result }` records that the step
 * happened, with its result; `"not-done"` lets it run again. The next `--retry` continues the run.
 */
export function resolvePausedRun(
  options: Omit<FixOptions, "flowFile"> & { readonly resolution: "not-done" | { readonly done: Json } },
): { readonly step: string } {
  const journal = new Journal(resolveJournalPath(options.cwd, options.dbPath));
  try {
    const run = journal.getRun(options.runId);
    if (!run) throw new Error(`run "${options.runId}" not found`);
    if (run.status !== "paused" || !run.pausedStep) {
      throw new Error(`run "${options.runId}" is ${run.status}, not paused: there is nothing to confirm`);
    }
    const step = run.pausedStep;
    journal.resolvePause(
      options.runId,
      options.resolution === "not-done" ? { step, rerun: true } : { step, result: options.resolution.done },
    );
    return { step };
  } finally {
    journal.close();
  }
}

/** The input a run was started with (journaled as `$input`), for `--retry`. */
export function runInput(cwd: string, runId: string, dbPath?: string): unknown {
  const journal = new Journal(resolveJournalPath(cwd, dbPath));
  try {
    return journal.stepResult(runId, "$input") ?? {};
  } finally {
    journal.close();
  }
}
