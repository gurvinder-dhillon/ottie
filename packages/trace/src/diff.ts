// SPDX-License-Identifier: Apache-2.0
// UI tree diffs for trace bundles (PH1-T09): what a step changed on screen, keyed by a stable path of role, name and
// automation id (refs are ephemeral, so they are never part of a key).

import type { UiNode, UiNodeStates } from "@taskwright/protocol";

/** A node as stored in a trace: no ephemeral ref, children nested. */
export interface TraceNode {
  readonly role: string;
  readonly name?: string;
  readonly value?: string;
  readonly automationId?: string;
  readonly states: UiNodeStates;
  readonly children?: readonly TraceNode[];
}

export interface TreeChange {
  readonly path: string;
  readonly before: { readonly value?: string; readonly states: UiNodeStates };
  readonly after: { readonly value?: string; readonly states: UiNodeStates };
}

export interface TreeDiff {
  /** Paths of nodes that appeared. */
  readonly added: readonly string[];
  /** Paths of nodes that disappeared. */
  readonly removed: readonly string[];
  /** Nodes whose value or states changed. */
  readonly changed: readonly TreeChange[];
}

/** Drops refs and other driver-internal fields, keeping what a person reading the trace needs. */
export function toTraceNode(node: UiNode): TraceNode {
  const children = node.children?.map(toTraceNode);
  return {
    role: node.role,
    ...(node.name !== undefined ? { name: node.name } : {}),
    ...(node.value !== undefined ? { value: node.value } : {}),
    ...(node.automationId !== undefined ? { automationId: node.automationId } : {}),
    states: node.states,
    ...(children && children.length > 0 ? { children } : {}),
  };
}

function label(node: TraceNode): string {
  const id = node.automationId ? `#${node.automationId}` : "";
  const name = node.name ? `[${JSON.stringify(node.name)}]` : "";
  return `${node.role}${id}${name}`;
}

/** Flattens a tree into path → node. Siblings with the same label get `:n` suffixes, in document order. */
function flatten(root: TraceNode | undefined): Map<string, TraceNode> {
  const out = new Map<string, TraceNode>();
  const walk = (node: TraceNode, parent: string) => {
    const base = parent ? `${parent} > ${label(node)}` : label(node);
    let path = base;
    for (let n = 2; out.has(path); n++) path = `${base}:${n}`;
    out.set(path, node);
    for (const child of node.children ?? []) walk(child, path);
  };
  if (root) walk(root, "");
  return out;
}

function sameStates(a: UiNodeStates, b: UiNodeStates): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof UiNodeStates>;
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

/** What changed between two trees. `before` is undefined for a target's first capture: everything is added. */
export function diffTrees(before: TraceNode | undefined, after: TraceNode): TreeDiff {
  const a = flatten(before);
  const b = flatten(after);
  const added = [...b.keys()].filter((p) => !a.has(p));
  const removed = [...a.keys()].filter((p) => !b.has(p));
  const changed: TreeChange[] = [];
  for (const [path, next] of b) {
    const prev = a.get(path);
    if (!prev || (prev.value === next.value && sameStates(prev.states, next.states))) continue;
    changed.push({
      path,
      before: { ...(prev.value !== undefined ? { value: prev.value } : {}), states: prev.states },
      after: { ...(next.value !== undefined ? { value: next.value } : {}), states: next.states },
    });
  }
  return { added, removed, changed };
}
