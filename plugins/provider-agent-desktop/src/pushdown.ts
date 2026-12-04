// SPDX-License-Identifier: Apache-2.0
// Native desktop locator pushdown (ADR-006 §3 & §11, PH1-T40): thin wrap over `agent-desktop find` and
// `agent-desktop wait` so desktop locators avoid full accessibility snapshots on supported selectors
// (`id=`, `role=`, `name=`, `text=`). Selectors `agent-desktop find` cannot express (such as `role=custom` or
// multi-match chained parents without a native ref) return `undefined` / `false` to fall back to snapshot matching.

import type { CanonicalRole, ParsedSelector, SelectorSegment, UiNode } from "@taskwright/protocol";
import { normaliseDesktopTree } from "./normalise.js";
import type { NormaliseContext, RawDesktopNode, RefRegistryEntry } from "./normalise.js";

/** Canonical roles mapped to `agent-desktop find --role <ROLE>` tokens. */
export const DESKTOP_QUERY_ROLES: Partial<Record<CanonicalRole, string>> = {
  window: "window",
  dialog: "dialog",
  button: "button",
  textbox: "textfield",
  checkbox: "checkbox",
  radio: "radio",
  combobox: "combobox",
  menu: "menu",
  menuitem: "menuitem",
  tab: "tab",
  table: "table",
  row: "row",
  cell: "cell",
  link: "link",
  text: "statictext",
  image: "image",
  tree: "tree",
  treeitem: "treeitem",
  toolbar: "toolbar",
};

export interface RawFindMatch extends Omit<RawDesktopNode, "ref_id"> {
  readonly ref_id?: string | null;
  readonly interactive?: boolean;
  readonly path?: readonly string[];
}

export interface FindData {
  readonly matches?: readonly RawFindMatch[];
  readonly total_matches?: number;
  readonly truncated?: boolean;
  readonly snapshot_id?: string;
}

export interface WaitData {
  readonly found?: boolean;
  readonly elapsed_ms?: number;
  readonly ref?: string | null;
  readonly role?: string;
  readonly text?: string;
}

function segmentHasFilter(segment: SelectorSegment): boolean {
  return (
    segment.role !== undefined ||
    segment.automationId !== undefined ||
    segment.name !== undefined ||
    segment.text !== undefined
  );
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function matchesText(candidate: string | undefined, expected: string, exact: boolean): boolean {
  if (candidate === undefined) return false;
  const normCandidate = normalizeText(candidate);
  const normExpected = normalizeText(expected);
  return exact ? normCandidate === normExpected : normCandidate.includes(normExpected);
}

/** Returns whether a parsed selector can be pushed down to `agent-desktop find`. */
export function canPushDownSelector(parsed: ParsedSelector): boolean {
  if (parsed.segments.length === 0) return false;
  const first = parsed.segments[0];
  if (!first || !segmentHasFilter(first)) return false;
  for (const segment of parsed.segments) {
    if (segment.role !== undefined && DESKTOP_QUERY_ROLES[segment.role] === undefined) {
      return false;
    }
  }
  return true;
}

/**
 * Builds the `agent-desktop find ...` argv for a single selector segment, or `undefined` when the segment has no
 * native `find` equivalent. Pure `nth=k` segments (no filter) are handled in-memory on the previous segment's matches.
 */
export function buildFindArgs(
  scope: readonly string[],
  segment: SelectorSegment,
  rootNativeRef?: string,
): string[] | undefined {
  if (!segmentHasFilter(segment)) return undefined;

  const args: string[] = ["find", ...scope];
  if (rootNativeRef) {
    args.push("--root", rootNativeRef);
  }
  if (segment.role !== undefined) {
    const desktopRole = DESKTOP_QUERY_ROLES[segment.role];
    if (!desktopRole) return undefined;
    args.push("--role", desktopRole);
  }
  if (segment.automationId !== undefined) {
    args.push("--native-id", segment.automationId);
  }
  if (segment.name !== undefined) {
    args.push("--name", segment.name);
  }
  if (segment.text !== undefined) {
    args.push("--text", segment.text);
  }

  // `agent-desktop find --exact` applies to name/value matching; only pass it when exactness does not conflict.
  const wantNameExact = segment.name !== undefined && segment.nameExact !== false;
  const wantTextExact = segment.text !== undefined && segment.textExact === true;
  if ((wantNameExact && segment.text === undefined) || (wantTextExact && segment.name === undefined)) {
    args.push("--exact");
  }

  return args;
}

/**
 * Normalises a `find` match into a canonical `UiNode`, preserving `automationId` when queried via `--native-id`
 * (since `agent-desktop find` omits `native_id` from match objects) and carrying forward sensitive-field markers.
 */
export function normaliseFindMatches(
  matches: readonly RawFindMatch[],
  segment: SelectorSegment,
  generation: number,
  nodeCounterStart: number,
  sensitiveNativeRefs: ReadonlySet<string>,
): { nodes: UiNode[]; refEntries: Map<string, RefRegistryEntry>; nextCounter: number } {
  const localRefMap = new Map<string, RefRegistryEntry>();
  const ctx: NormaliseContext = {
    generation,
    refMap: localRefMap,
    nodeCounter: nodeCounterStart,
  };

  const nodes: UiNode[] = [];
  for (const raw of matches) {
    const hasNativeId = raw.native_id != null || raw.identifier != null || raw.automation_id != null;
    const { ref_id, ...rest } = raw;
    const rawNode: RawDesktopNode = {
      ...rest,
      ...(typeof ref_id === "string" && ref_id.length > 0 ? { ref_id } : {}),
      ...(!hasNativeId && segment.automationId !== undefined ? { identifier: segment.automationId } : {}),
    };
    const node = normaliseDesktopTree(rawNode, ctx);
    const info = localRefMap.get(node.ref);
    if (info?.nativeRef && sensitiveNativeRefs.has(info.nativeRef) && !info.isSensitive) {
      localRefMap.set(node.ref, { ...info, isSensitive: true });
    }
    if (!matchesSegmentLocally(node, segment)) {
      localRefMap.delete(node.ref);
      continue;
    }
    nodes.push(node);
  }

  const sliced =
    segment.nth !== undefined ? (nodes[segment.nth] !== undefined ? [nodes[segment.nth] as UiNode] : []) : nodes;

  return { nodes: sliced, refEntries: localRefMap, nextCounter: ctx.nodeCounter };
}

/**
 * Verifies Taskwright's exact/substring semantics on `find` matches (for example, `agent-desktop find --text` can
 * also match ancestor window nodes whose own `name` and `value` do not contain the text).
 */
export function matchesSegmentLocally(node: UiNode, segment: SelectorSegment): boolean {
  if (segment.role !== undefined && node.role !== segment.role) return false;
  if (segment.automationId !== undefined && node.automationId !== segment.automationId) return false;
  if (segment.name !== undefined && !matchesText(node.name, segment.name, segment.nameExact !== false)) return false;
  if (segment.text !== undefined) {
    const exact = segment.textExact === true;
    if (!matchesText(node.name, segment.text, exact) && !matchesText(node.value, segment.text, exact)) {
      return false;
    }
  }
  return true;
}

export function nodeMatchesHasText(node: UiNode, hasText: string | RegExp): boolean {
  const candidates = [node.value, node.name].filter((s): s is string => typeof s === "string");
  return candidates.some((text) => (typeof hasText === "string" ? text.includes(hasText) : hasText.test(text)));
}

export function isPureTextSelector(parsed: ParsedSelector): { text: string; exact: boolean } | undefined {
  if (parsed.segments.length !== 1) return undefined;
  const seg = parsed.segments[0];
  if (
    !seg ||
    seg.text === undefined ||
    seg.role !== undefined ||
    seg.name !== undefined ||
    seg.automationId !== undefined ||
    seg.nth !== undefined
  ) {
    return undefined;
  }
  return { text: seg.text, exact: seg.textExact === true };
}
