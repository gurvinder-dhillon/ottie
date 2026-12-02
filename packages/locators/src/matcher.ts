import type { ActionRequest, ParsedSelector, SelectorSegment, UiNode } from "@taskwright/protocol";
import { parseSelector } from "./parser.js";

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function matchesString(candidate: string | undefined, expectedNormalized: string, exact: boolean): boolean {
  if (candidate === undefined) {
    return false;
  }
  const normalized = normalizeText(candidate);
  return exact ? normalized === expectedNormalized : normalized.includes(expectedNormalized);
}

interface CompiledSegment {
  readonly role: SelectorSegment["role"];
  readonly automationId: string | undefined;
  readonly nameNormalized: string | undefined;
  readonly nameExact: boolean;
  readonly textNormalized: string | undefined;
  readonly textExact: boolean;
  readonly nth: number | undefined;
  readonly hasFilter: boolean;
}

function compileSegment(segment: SelectorSegment): CompiledSegment {
  const hasFilter =
    segment.role !== undefined ||
    segment.automationId !== undefined ||
    segment.name !== undefined ||
    segment.text !== undefined;

  return {
    role: segment.role,
    automationId: segment.automationId,
    nameNormalized: segment.name !== undefined ? normalizeText(segment.name) : undefined,
    nameExact: segment.nameExact !== false,
    textNormalized: segment.text !== undefined ? normalizeText(segment.text) : undefined,
    textExact: segment.textExact === true,
    nth: segment.nth,
    hasFilter,
  };
}

function matchesNode(node: UiNode, seg: CompiledSegment): boolean {
  if (seg.role !== undefined && node.role !== seg.role) {
    return false;
  }
  if (seg.automationId !== undefined && node.automationId !== seg.automationId) {
    return false;
  }
  if (seg.nameNormalized !== undefined && !matchesString(node.name, seg.nameNormalized, seg.nameExact)) {
    return false;
  }
  if (seg.textNormalized !== undefined) {
    const matchesName = matchesString(node.name, seg.textNormalized, seg.textExact);
    const matchesValue = !matchesName && matchesString(node.value, seg.textNormalized, seg.textExact);
    if (!matchesName && !matchesValue) {
      return false;
    }
  }
  return true;
}

function collectMatches(roots: readonly UiNode[], includeRoots: boolean, seg: CompiledSegment): UiNode[] {
  // Pure `nth=k` segment narrows the current candidate list directly.
  if (!seg.hasFilter && seg.nth !== undefined) {
    const picked = roots[seg.nth];
    return picked ? [picked] : [];
  }

  const out: UiNode[] = [];
  const seen = roots.length > 1 ? new Set<UiNode>() : undefined;
  const stack: UiNode[] = [];

  for (let i = roots.length - 1; i >= 0; i--) {
    const r = roots[i];
    if (!r) {
      continue;
    }
    if (includeRoots) {
      stack.push(r);
    } else if (r.children && r.children.length > 0) {
      for (let j = r.children.length - 1; j >= 0; j--) {
        const child = r.children[j];
        if (child) {
          stack.push(child);
        }
      }
    }
  }

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    if (seen) {
      if (seen.has(node)) {
        continue;
      }
      seen.add(node);
    }

    if (matchesNode(node, seg)) {
      out.push(node);
    }

    const children = node.children;
    if (children && children.length > 0) {
      for (let j = children.length - 1; j >= 0; j--) {
        const child = children[j];
        if (child) {
          stack.push(child);
        }
      }
    }
  }

  if (seg.nth !== undefined) {
    const picked = out[seg.nth];
    return picked ? [picked] : [];
  }

  return out;
}

/**
 * Matches a parsed or raw chained selector against a `UiNode` tree in
 * document order.
 */
export function matchSelector(root: UiNode, selector: string | ParsedSelector): UiNode[] {
  const parsed = typeof selector === "string" ? parseSelector(selector) : selector;

  let current: UiNode[] = [root];

  for (let i = 0; i < parsed.segments.length; i++) {
    const rawSeg = parsed.segments[i];
    if (!rawSeg) {
      continue;
    }
    const seg = compileSegment(rawSeg);
    current = collectMatches(current, i === 0, seg);
    if (current.length === 0) {
      return [];
    }
  }

  return current;
}

/**
 * Checks whether a `UiNode` satisfies actionability preconditions for a given
 * action kind (visible for observation; visible + enabled for interaction).
 */
export function isActionable(node: UiNode, actionKind: ActionRequest["kind"]): boolean {
  if (!node.states.visible) {
    return false;
  }
  if (actionKind === "read" || actionKind === "hover") {
    return true;
  }
  return node.states.enabled;
}
