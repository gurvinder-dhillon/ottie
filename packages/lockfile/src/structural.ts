// SPDX-License-Identifier: Apache-2.0
// Healing rung 2 (ADR-005 §3, PH1-T04): structural diff against the last good layout. Rung 1 needs one clue to match
// exactly; after a redesign often none does (the id, the label and the position all changed). This rung scores every
// node with the target's role by how much its surroundings still look like the recorded ones (its siblings in order,
// its ancestors, its name, its id, its relative position) and accepts the best only if it is both good enough and
// clearly better than the runner-up. No model is involved.

import type { UiNode } from "@taskwright/protocol";
import { structuralContext } from "./fingerprint.js";
import type { LockfileFingerprint } from "./schema.js";

export interface StructuralMatch {
  readonly node: UiNode;
  /** Similarity of the chosen node, 0..1. */
  readonly score: number;
  /** Similarity of the next best candidate, 0..1 (0 when there is none). */
  readonly runnerUp: number;
}

export interface StructuralOptions {
  /** Minimum similarity to accept (default 0.55). */
  readonly threshold?: number;
  /** Minimum lead over the runner-up (default 0.12): close calls are never healed. */
  readonly margin?: number;
}

/** Weights of the similarity components; they sum to 1. */
const WEIGHTS = { siblings: 0.35, ancestors: 0.2, name: 0.25, id: 0.1, position: 0.1 } as const;

function bigrams(text: string): string[] {
  const t = ` ${text.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Dice coefficient over character bigrams: 1 for equal strings, near 0 for unrelated ones. */
export function textSimilarity(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const x = bigrams(a);
  const counts = new Map<string, number>();
  for (const g of x) counts.set(g, (counts.get(g) ?? 0) + 1);
  let shared = 0;
  for (const g of bigrams(b)) {
    const n = counts.get(g) ?? 0;
    if (n > 0) {
      shared++;
      counts.set(g, n - 1);
    }
  }
  return (2 * shared) / (x.length + bigrams(b).length);
}

/** Two signatures (`role` or `role:name`) are the same element if the roles match and the names are close. */
function sameElement(a: string, b: string): boolean {
  if (a === b) return true;
  const [ra, ...na] = a.split(":");
  const [rb, ...nb] = b.split(":");
  if (ra !== rb) return false;
  const nameA = na.join(":");
  const nameB = nb.join(":");
  return !nameA || !nameB ? false : textSimilarity(nameA, nameB) >= 0.7;
}

/** How alike two sequences are: twice their longest common subsequence over their total length. */
function sequenceSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const dp: number[] = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j] ?? 0;
      dp[j] = sameElement(a[i - 1] ?? "", b[j - 1] ?? "") ? prev + 1 : Math.max(dp[j] ?? 0, dp[j - 1] ?? 0);
      prev = temp;
    }
  }
  return (2 * (dp[b.length] ?? 0)) / (a.length + b.length);
}

interface Candidate {
  readonly node: UiNode;
  readonly ancestors: string[];
  readonly siblings: string[];
  readonly position: number;
}

function candidates(root: UiNode, role: UiNode["role"], mask: (t: string) => string): Candidate[] {
  const out: Candidate[] = [];
  const walk = (node: UiNode, chain: UiNode[]) => {
    const path = [...chain, node];
    if (node.role === role) {
      const { ancestors, siblings } = structuralContext(path, mask);
      const index = siblings.indexOf("*");
      out.push({ node, ancestors, siblings, position: siblings.length > 1 ? index / (siblings.length - 1) : 0 });
    }
    for (const child of node.children ?? []) walk(child, path);
  };
  walk(root, []);
  return out;
}

/** The name in a `role:name` signature. */
const nameOf = (signature: string) => signature.split(":").slice(1).join(":");

/** Words of three letters or more, lowercased: "Invoice No." -> ["invoice"]. */
function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

/**
 * How close `candidate` is to the recorded `name`, as bigram similarity, but 0 unless they share a real word: short
 * unrelated labels share bigrams by accident ("Amount" and "Discount" share "ount").
 */
export function nameSimilarity(name: string | undefined, candidate: string | undefined): number {
  if (!name || !candidate) return 0;
  const a = words(name);
  if (![...words(candidate)].some((w) => a.has(w))) return 0;
  return textSimilarity(name, candidate);
}

/**
 * Whether `node` could be the fingerprint's target at all: its name is still close to the recorded one (at least
 * `minSimilarity`, sharing a word), and it does not look more like one of the target's recorded siblings or anchors
 * than like the target (then it is that other element, and the target is gone). Rung 2 uses the default; rung 1's
 * weak clues (anchors, structural path), which have no structural score behind them, ask for more.
 */
export function plausibleTarget(
  fingerprint: LockfileFingerprint,
  node: UiNode,
  minSimilarity = MIN_NAME_SIMILARITY,
): boolean {
  const asTarget = nameSimilarity(fingerprint.name, node.name);
  if (asTarget < minSimilarity) return false;
  const siblings = (fingerprint.context?.siblings ?? []).filter((s) => s !== "*").map(nameOf);
  const others = [...siblings, ...fingerprint.anchors].filter(Boolean);
  return others.every((other) => textSimilarity(other, node.name) < asTarget);
}

/** Below this the candidate's name is unrelated to the recorded one: that is for a model to judge (rung 3), not us. */
const MIN_NAME_SIMILARITY = 0.45;

function score(fingerprint: LockfileFingerprint, c: Candidate): number {
  const context = fingerprint.context;
  if (!context) return 0;
  const recordedIndex = context.siblings.indexOf("*");
  const recordedPosition = context.siblings.length > 1 ? recordedIndex / (context.siblings.length - 1) : 0;
  return (
    WEIGHTS.siblings * sequenceSimilarity(context.siblings, c.siblings) +
    WEIGHTS.ancestors * sequenceSimilarity(context.ancestors, c.ancestors) +
    WEIGHTS.name * nameSimilarity(fingerprint.name, c.node.name) +
    WEIGHTS.id * textSimilarity(fingerprint.automationId, c.node.automationId) +
    WEIGHTS.position * (1 - Math.abs(recordedPosition - c.position))
  );
}

export interface RankedCandidate {
  readonly node: UiNode;
  readonly score: number;
  /** Whether it passes `plausibleTarget`: only plausible candidates can be healed onto automatically. */
  readonly plausible: boolean;
}

/**
 * Every node with the fingerprint's role, best first, with its structural similarity and whether it is plausible.
 * `taskwright fix` shows these to a person or coding agent, including the ones healing refused (PH1-T11).
 */
export function rankByStructure(
  root: UiNode,
  fingerprint: LockfileFingerprint,
  mask: (text: string) => string = (t) => t,
): RankedCandidate[] {
  if (!fingerprint.context) return [];
  return candidates(root, fingerprint.role, mask)
    .map((c) => ({
      node: c.node,
      score: Number(score(fingerprint, c).toFixed(3)),
      plausible: plausibleTarget(fingerprint, c.node),
    }))
    .sort((a, b) => b.score - a.score);
}

/**
 * The node whose surroundings best match the fingerprint's recorded context, if it scores at least `threshold` and
 * leads the runner-up by at least `margin`. Only plausible candidates compete: same role, a name still close to the
 * recorded one, and not a better fit for another recorded sibling. Fingerprints without `context` never match.
 */
export function findByStructure(
  root: UiNode,
  fingerprint: LockfileFingerprint,
  options: StructuralOptions = {},
  mask: (text: string) => string = (t) => t,
): StructuralMatch | undefined {
  if (!fingerprint.context) return undefined;
  // Plausibility first: it is cheap, and scoring (sequence alignment) is not.
  const [best, second] = candidates(root, fingerprint.role, mask)
    .filter((c) => plausibleTarget(fingerprint, c.node))
    .map((c) => ({ node: c.node, score: Number(score(fingerprint, c).toFixed(3)) }))
    .sort((a, b) => b.score - a.score);
  if (!best) return undefined;
  const runnerUp = second?.score ?? 0;
  if (best.score < (options.threshold ?? 0.55) || best.score - runnerUp < (options.margin ?? 0.12)) return undefined;
  return { node: best.node, score: best.score, runnerUp };
}
