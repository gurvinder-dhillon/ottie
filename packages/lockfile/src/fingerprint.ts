import type { UiNode } from "@taskwright/protocol";
import type { LockfileAttributeValue, LockfileFingerprint } from "./schema.js";

const SENSITIVE_ATTR_KEYS = new Set(["value", "rawvalue", "innertext", "textcontent", "password", "secret", "token"]);
const SENSITIVE_HINTS = ["password", "secret", "securetext", "token", "apikey", "api-key", "api_key"];

export interface ExtractFingerprintOptions {
  readonly selector: string;
  readonly driver: string;
  /** Mark true when a SecretRef was injected or the field is sensitive (Threat Model T1). */
  readonly sensitive?: boolean;
  /** Secret masker function (e.g. `kernel.masker.maskString`). */
  readonly mask?: (text: string) => string;
  /** Optional relative path to a pre-masked visual crop file (ignored when sensitive). */
  readonly cropFile?: string;
}

interface FoundTarget {
  readonly node: UiNode;
  readonly path: readonly { readonly node: UiNode; readonly sameRoleIndex: number }[];
  readonly parent?: UiNode;
  readonly siblingIndex: number;
}

function findNodeWithPath(root: UiNode, targetRef: string): FoundTarget | undefined {
  function walk(
    current: UiNode,
    parent: UiNode | undefined,
    sameRoleIndex: number,
    acc: Array<{ node: UiNode; sameRoleIndex: number }>,
  ): FoundTarget | undefined {
    const nextAcc = [...acc, { node: current, sameRoleIndex }];
    if (current.ref === targetRef) {
      return {
        node: current,
        ...(parent !== undefined ? { parent } : {}),
        path: nextAcc,
        siblingIndex: sameRoleIndex,
      };
    }

    const children = current.children ?? [];
    const roleCounts = new Map<string, number>();
    for (const child of children) {
      const idx = roleCounts.get(child.role) ?? 0;
      roleCounts.set(child.role, idx + 1);
      const found = walk(child, current, idx, nextAcc);
      if (found) return found;
    }
    return undefined;
  }

  return walk(root, undefined, 0, []);
}

export function isSensitiveUiNode(node: UiNode): boolean {
  const attrs = node.nativeAttrs ?? {};
  const typeAttr = typeof attrs["type"] === "string" ? attrs["type"].toLowerCase() : "";
  if (typeAttr === "password") return true;

  const rawRole = typeof attrs["rawRole"] === "string" ? attrs["rawRole"].toLowerCase() : "";
  if (rawRole.includes("securetext") || rawRole.includes("password")) return true;

  const idHint = (node.automationId ?? "").toLowerCase();
  for (const hint of SENSITIVE_HINTS) {
    if (idHint.includes(hint)) return true;
  }
  return false;
}

function extractSafeAttributes(
  node: UiNode,
  sensitive: boolean,
  mask: (text: string) => string,
): Record<string, LockfileAttributeValue> | undefined {
  const raw = node.nativeAttrs;
  if (!raw) return undefined;

  const out: Record<string, LockfileAttributeValue> = {};
  for (const key of Object.keys(raw).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const lowerKey = key.toLowerCase();
    // Never persist ephemeral native refs or sensitive/value attributes.
    if (lowerKey === "nativeref" || SENSITIVE_ATTR_KEYS.has(lowerKey)) continue;
    if (sensitive && (lowerKey.includes("value") || lowerKey.includes("text"))) continue;

    const val = raw[key];
    if (typeof val === "string") {
      const cleaned = mask(val);
      if (cleaned.length > 0) out[key] = cleaned;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = val;
    } else if (typeof val === "boolean") {
      out[key] = val;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function extractAnchors(found: FoundTarget, mask: (text: string) => string): string[] {
  const anchors = new Set<string>();
  const add = (raw?: string) => {
    if (!raw) return;
    const cleaned = mask(raw).trim();
    if (cleaned.length > 0 && cleaned !== "[REDACTED]") {
      anchors.add(cleaned);
    }
  };

  if (found.parent && !isSensitiveUiNode(found.parent)) {
    add(found.parent.name);
    for (const sibling of found.parent.children ?? []) {
      if (sibling.ref === found.node.ref || isSensitiveUiNode(sibling)) continue;
      if (sibling.role === "text" || sibling.role === "button" || sibling.role === "tab") {
        add(sibling.name ?? sibling.value);
      }
      if (anchors.size >= 5) break;
    }
  }

  return [...anchors];
}

/** `role` or `role:name` (masked; sensitive nodes keep only their role). */
export function nodeSignature(node: UiNode, mask: (text: string) => string = (t) => t): string {
  const name = node.name && !isSensitiveUiNode(node) ? mask(node.name).trim().slice(0, 80) : "";
  return name ? `${node.role}:${name}` : node.role;
}

/** An unnamed container with a single child, e.g. a layout `div`: structurally invisible to healing (PH1-T04). */
export function isTransparent(node: UiNode): boolean {
  return !node.name && node.role === "custom" && (node.children?.length ?? 0) === 1;
}

/** The node a wrapper chain stands for: descends through transparent wrappers. */
export function unwrap(node: UiNode): UiNode {
  let current = node;
  while (isTransparent(current) && current.children?.[0]) current = current.children[0];
  return current;
}

const MAX_ANCESTORS = 4;
const MAX_SIBLINGS = 24;

/**
 * Extracts a deterministic, secret-safe `LockfileFingerprint` for `targetRef` within `root`
 * (ADR-005 §2.4, Threat Model T1).
 */
export function extractFingerprint(
  root: UiNode,
  targetRef: string,
  options: ExtractFingerprintOptions,
): LockfileFingerprint {
  const found = findNodeWithPath(root, targetRef);
  if (!found) {
    throw new Error(`Target ref "${targetRef}" not found in snapshot tree`);
  }

  const mask = options.mask ?? ((s: string) => s);
  const sensitive = Boolean(options.sensitive || isSensitiveUiNode(found.node));
  const structuralPath = found.path.map((step, idx) =>
    idx === 0 ? step.node.role : `${step.node.role}[${step.sameRoleIndex}]`,
  );

  const safeName = found.node.name ? mask(found.node.name) : undefined;
  const rawLabel = typeof found.node.nativeAttrs?.["label"] === "string" ? found.node.nativeAttrs["label"] : undefined;
  const safeLabel = rawLabel ? mask(rawLabel) : undefined;
  const safeAutomationId = found.node.automationId ? mask(found.node.automationId) : undefined;
  const attributes = extractSafeAttributes(found.node, sensitive, mask);
  const anchors = extractAnchors(found, mask);

  // ADR-005 §2.4 / Threat Model T1: NEVER attach visual crops for sensitive fields.
  const cropFile = !sensitive && options.cropFile ? options.cropFile : undefined;

  return {
    selector: mask(options.selector),
    driver: options.driver,
    role: found.node.role,
    ...(safeName ? { name: safeName } : {}),
    ...(safeLabel ? { label: safeLabel } : {}),
    ...(safeAutomationId ? { automationId: safeAutomationId } : {}),
    ...(attributes ? { attributes } : {}),
    structuralPath,
    anchors,
    siblingIndex: found.siblingIndex,
    ...(sensitive ? { sensitive: true } : {}),
    ...(cropFile ? { cropFile } : {}),
    context: structuralContext(
      found.path.map((step) => step.node),
      mask,
    ),
  };
}

/**
 * The structural context of the last node of `chain` (root first): its ancestors (nearest first) and its parent's
 * children, both seen through transparent wrappers, so wrapping a field in a layout container changes neither.
 */
export function structuralContext(
  chain: readonly UiNode[],
  mask: (text: string) => string,
): { ancestors: string[]; siblings: string[] } {
  const target = chain.at(-1);
  const ancestors = chain.slice(0, -1).filter((n) => !isTransparent(n));
  const parent = ancestors.at(-1);
  const kids = parent?.children?.map(unwrap) ?? (target ? [target] : []);
  return {
    ancestors: [...ancestors]
      .reverse()
      .slice(0, MAX_ANCESTORS)
      .map((n) => nodeSignature(n, mask)),
    siblings: kids.slice(0, MAX_SIBLINGS).map((k) => (k === target ? "*" : nodeSignature(k, mask))),
  };
}
