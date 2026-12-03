// SPDX-License-Identifier: Apache-2.0
// Healing rung 1 (ADR-005 §3, PH1-T03): find a target whose selector broke by trying the other parts of its recorded
// fingerprint, cheapest and most specific first. No model is involved. A strategy counts only when it finds exactly
// one node with the fingerprint's role: an ambiguous or empty match is never a heal.

import type { UiNode } from "@taskwright/protocol";
import type { LockfileFingerprint } from "./schema.js";
import { plausibleTarget } from "./structural.js";

export type HealStrategy = "automation-id" | "name" | "label" | "anchors" | "structural-path";

export interface HealMatch {
  readonly node: UiNode;
  readonly strategy: HealStrategy;
}

interface Placed {
  readonly node: UiNode;
  readonly parent?: UiNode;
  /** `role[index among same-role siblings]` from the root, like `structuralPath` in fingerprints. */
  readonly path: readonly string[];
}

function place(root: UiNode): Placed[] {
  const out: Placed[] = [];
  const walk = (node: UiNode, parent: UiNode | undefined, path: string[]) => {
    out.push({ node, ...(parent ? { parent } : {}), path });
    const counts = new Map<string, number>();
    for (const child of node.children ?? []) {
      const index = counts.get(child.role) ?? 0;
      counts.set(child.role, index + 1);
      walk(child, node, [...path, `${child.role}[${index}]`]);
    }
  };
  walk(root, undefined, [root.role]);
  return out;
}

function label(node: UiNode): string | undefined {
  const value = node.nativeAttrs?.["label"];
  return typeof value === "string" ? value : undefined;
}

/** Text near a node: its parent's name and the names of its text, button and tab siblings (as fingerprints record). */
function nearbyText(placed: Placed): Set<string> {
  const near = new Set<string>();
  if (placed.parent?.name) near.add(placed.parent.name.trim());
  for (const sibling of placed.parent?.children ?? []) {
    if (sibling === placed.node) continue;
    if (sibling.role === "text" || sibling.role === "button" || sibling.role === "tab") {
      const text = (sibling.name ?? sibling.value ?? "").trim();
      if (text) near.add(text);
    }
  }
  return near;
}

/** Anchors and position are weak clues: they need a name at least this close (shared word, PH1-T04). */
const WEAK_CLUE_SIMILARITY = 0.6;

const same = (a: string | undefined, b: string | undefined) =>
  a !== undefined && b !== undefined && a.trim() === b.trim();

/**
 * The single node in `root` that the fingerprint identifies by one of its alternate strategies, or `undefined`.
 * Strategies, in order: automation id, accessible name, label, nearby anchor text (all recorded anchors must still be
 * near it), structural path. Anchors and path are weak clues (any field in the same place fits them), so they only
 * count for a node whose name is still close to the recorded one (`plausibleTarget`, PH1-T04). If a strategy matches
 * several nodes the search stops: ambiguity is never resolved by a weaker clue.
 */
export function findByFingerprint(root: UiNode, fingerprint: LockfileFingerprint): HealMatch | undefined {
  const result = matchFingerprint(root, fingerprint);
  return result === "ambiguous" ? undefined : result;
}

/** Like `findByFingerprint`, but tells "nothing fits" (`undefined`) apart from "several fit" (`"ambiguous"`). */
export function matchFingerprint(root: UiNode, fingerprint: LockfileFingerprint): HealMatch | "ambiguous" | undefined {
  const candidates = place(root).filter((p) => p.node.role === fingerprint.role);
  const strategies: Array<[HealStrategy, ((p: Placed) => boolean) | undefined]> = [
    [
      "automation-id",
      fingerprint.automationId ? (p) => same(p.node.automationId, fingerprint.automationId) : undefined,
    ],
    ["name", fingerprint.name ? (p) => same(p.node.name, fingerprint.name) : undefined],
    [
      "label",
      fingerprint.label
        ? (p) => same(label(p.node), fingerprint.label) || same(p.node.name, fingerprint.label)
        : undefined,
    ],
    [
      "anchors",
      fingerprint.anchors.length > 0
        ? (p) => {
            const near = nearbyText(p);
            return (
              fingerprint.anchors.every((a) => near.has(a.trim())) &&
              plausibleTarget(fingerprint, p.node, WEAK_CLUE_SIMILARITY)
            );
          }
        : undefined,
    ],
    [
      "structural-path",
      fingerprint.structuralPath.length > 0
        ? (p) =>
            p.path.length === fingerprint.structuralPath.length &&
            p.path.every((s, i) => s === fingerprint.structuralPath[i]) &&
            plausibleTarget(fingerprint, p.node, WEAK_CLUE_SIMILARITY)
        : undefined,
    ],
  ];
  for (const [strategy, test] of strategies) {
    if (!test) continue;
    const hits = candidates.filter(test);
    if (hits.length === 1 && hits[0]) return { node: hits[0].node, strategy };
    // Two or more nodes fit a stronger clue: the target cannot be told apart, so weaker clues must not decide.
    if (hits.length > 1) return "ambiguous";
  }
  return undefined;
}
