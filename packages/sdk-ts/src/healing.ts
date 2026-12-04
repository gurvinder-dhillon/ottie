// SPDX-License-Identifier: Apache-2.0
// Healing rung 1 in the runtime (ADR-005, PH1-T03). Each flow has a lockfile of target fingerprints. When a selector
// stops matching, its fingerprint's other clues (automation id, name, label, anchors, path) may find the target again,
// with no model call. Rules (ADR-005 §7):
//   - a heal is only used inside a step that declares `postCondition`, and only counts if that check passes;
//   - a run never rewrites the committed lockfile: heals are recorded as run events (and so in the trace);
//   - only `update: true` (local development) records fingerprints and writes accepted heals to the working copy.

import type { LocatorOptions } from "@taskwright/locators";
import {
  createLockfileSession,
  extractFingerprint,
  findByStructure,
  matchFingerprint,
  loadLockfile,
  lockfileKey,
  saveLockfile,
} from "@taskwright/lockfile";
import type { LockfileFingerprint, LockfileSession } from "@taskwright/lockfile";
import { parseSelector } from "@taskwright/locators";
import type { RunEventInput, UiNode } from "@taskwright/protocol";

export interface LockfileOptions {
  /** The flow's file; its lockfile sits next to it (`invoice.flow.ts` → `invoice.lock.json`, ADR-005 §2.1). */
  readonly flowPath: string;
  /** Environment overlay to read (`invoice.lock.staging.json`, ADR-005 §2.5). */
  readonly environment?: string;
  /**
   * Local development only: record a fingerprint for every target a step acts on, and write accepted heals to the
   * working copy (ADR-005 §7). Off by default, so production runs never change the committed lockfile.
   */
  readonly update?: boolean;
}

/** The step a locator acts in, as the healer needs it. */
export interface ActiveStep {
  readonly name: string;
  readonly hasPostCondition: boolean;
}

interface PendingHeal {
  readonly key: string;
  readonly target: string;
  readonly strategy: string;
  readonly score?: number;
  readonly fingerprint?: LockfileFingerprint;
}

/** The target name of a selector (ADR-005 §2.2): its last segment's name, automation id or text, else the selector. */
export function targetName(selector: string): string {
  try {
    const last = parseSelector(selector).segments.at(-1);
    return last?.name ?? last?.automationId ?? last?.text ?? selector;
  } catch {
    return selector;
  }
}

/**
 * Healing for one run: lockfile fingerprints, rung 1 and rung 2, and the post-condition rule (ADR-005). The SDK's
 * runtime uses it, and so does the kernel server for runs driven from other languages (`taskwright kernel`).
 */
export class RunHealer {
  private readonly session: LockfileSession;
  private readonly pending = new Map<string, PendingHeal[]>();
  private readonly reported = new Set<string>();
  private dirty = false;

  constructor(
    private readonly options: LockfileOptions,
    flowId: string,
    private readonly mask: (text: string) => string,
    private readonly record: (event: RunEventInput) => Promise<void>,
    /** Called for every accepted heal, with the healed target's new fingerprint (the trace keeps it). */
    private readonly onAccepted?: (heal: {
      step: string;
      lock_key: string;
      target: string;
      strategy: string;
      score?: number;
      fingerprint: LockfileFingerprint;
    }) => void,
  ) {
    const initial = loadLockfile(options.flowPath, options.environment ? { env: options.environment } : {});
    this.session = createLockfileSession({ flowId, mask, ...(initial ? { initial } : {}) });
  }

  /** Locator options that heal `selector` and, in update mode, record its fingerprint. */
  locatorOptions(selector: string, driverId: string, step: () => ActiveStep | undefined): LocatorOptions {
    const name = targetName(selector);
    return {
      // Recording needs the snapshot a target was found in, so update mode resolves from snapshots.
      ...(this.options.update ? { pushdown: false } : {}),
      heal: { find: (root) => this.heal(root, selector, name, driverId, step()) },
      onResolved: (node, root) => this.remember(node, root, selector, name, driverId, step()),
    };
  }

  /** Called when a step's body finished: `ok` is true only if it completed and its postCondition passed. */
  async stepEnded(stepName: string, ok: boolean): Promise<void> {
    const heals = this.pending.get(stepName) ?? [];
    this.pending.delete(stepName);
    for (const heal of heals) {
      await this.record({
        type: ok ? "heal.accepted" : "heal.rejected",
        step: stepName,
        lock_key: this.mask(heal.key),
        heal_strategy: heal.strategy,
        ...(heal.score !== undefined ? { heal_score: heal.score } : {}),
      });
      if (ok && heal.fingerprint) {
        this.onAccepted?.({
          step: stepName,
          lock_key: this.mask(heal.key),
          target: heal.target,
          strategy: heal.strategy,
          ...(heal.score !== undefined ? { score: heal.score } : {}),
          fingerprint: heal.fingerprint,
        });
      }
      if (ok && this.options.update && heal.fingerprint) {
        this.session.put(stepName, heal.target, heal.fingerprint);
        this.dirty = true;
      }
    }
  }

  /** Writes the lockfile when update mode changed it; returns the path written, if any. */
  finish(): string | undefined {
    if (!this.options.update || !this.dirty) return undefined;
    return saveLockfile(this.options.flowPath, this.session.toLockfile());
  }

  private async heal(
    root: UiNode,
    selector: string,
    name: string,
    driverId: string,
    step: ActiveStep | undefined,
  ): Promise<UiNode | undefined> {
    if (!step) return undefined;
    const key = lockfileKey(step.name, name);
    const fingerprint = this.session.get(step.name, name);
    if (!fingerprint) return undefined;
    // Rung 1: one of the fingerprint's clues fits exactly. Rung 2: the layout around a node still looks like the
    // recorded one (PH1-T04); only tried when rung 1 found nothing, never when several nodes fit a clue.
    const exact = matchFingerprint(root, fingerprint);
    if (exact === "ambiguous") return undefined;
    const structural = exact ? undefined : findByStructure(root, fingerprint, {}, this.mask);
    const match: { node: UiNode; strategy: string; score?: number } | undefined =
      exact ??
      (structural ? { node: structural.node, strategy: "structural-diff", score: structural.score } : undefined);
    if (!match) return undefined;
    if (!step.hasPostCondition) {
      // ADR-005 §7: without a postCondition nothing can confirm the heal, so it is reported and not used.
      if (!this.reported.has(key)) {
        this.reported.add(key);
        await this.record({
          type: "heal.skipped",
          step: step.name,
          lock_key: this.mask(key),
          heal_strategy: match.strategy,
          selector: this.mask(selector),
          error: "the step declares no postCondition, so a heal could not be verified",
        });
      }
      return undefined;
    }
    let healed: LockfileFingerprint | undefined;
    try {
      healed = extractFingerprint(root, match.node.ref, { selector, driver: driverId, mask: this.mask });
    } catch {
      healed = undefined;
    }
    const list = this.pending.get(step.name) ?? [];
    list.push({
      key,
      target: name,
      strategy: match.strategy,
      ...(match.score !== undefined ? { score: match.score } : {}),
      ...(healed ? { fingerprint: healed } : {}),
    });
    this.pending.set(step.name, list);
    await this.record({
      type: "action.healed",
      step: step.name,
      lock_key: this.mask(key),
      heal_strategy: match.strategy,
      ...(match.score !== undefined ? { heal_score: match.score } : {}),
      selector: this.mask(selector),
    });
    return match.node;
  }

  private remember(
    node: UiNode,
    root: UiNode | undefined,
    selector: string,
    name: string,
    driverId: string,
    step: ActiveStep | undefined,
  ): void {
    if (!this.options.update || !root || !step) return;
    const key = lockfileKey(step.name, name);
    // A heal pending in this step keeps its own fingerprint until the step's postCondition decides.
    if (this.pending.get(step.name)?.some((h) => h.key === key)) return;
    const before = JSON.stringify(this.session.get(step.name, name) ?? null);
    try {
      this.session.record(step.name, name, { root, ref: node.ref, selector, driver: driverId });
    } catch {
      return;
    }
    if (JSON.stringify(this.session.get(step.name, name)) !== before) this.dirty = true;
  }
}
