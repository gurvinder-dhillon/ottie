import type {
  ActionErrorCode,
  ActionRequest,
  CanonicalRole,
  Rect,
  SecretRef,
  TargetDescriptor,
  UiNode,
} from "@taskwright/protocol";
import type { AgentDesktopErrorEnvelope } from "./cli.js";

const BIDI_MARKS_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const DESKTOP_ROLE_MAP: Readonly<Record<string, CanonicalRole>> = {
  window: "window",
  application: "window",
  dialog: "dialog",
  sheet: "dialog",
  alert: "dialog",
  alertdialog: "dialog",
  button: "button",
  pushbutton: "button",
  menubutton: "button",
  textfield: "textbox",
  textarea: "textbox",
  textbox: "textbox",
  text_area: "textbox",
  searchfield: "textbox",
  searchbox: "textbox",
  securetextfield: "textbox",
  passwordfield: "textbox",
  spinbutton: "textbox",
  checkbox: "checkbox",
  switch: "checkbox",
  toggle: "checkbox",
  radio: "radio",
  radiobutton: "radio",
  combobox: "combobox",
  popupbutton: "combobox",
  dropdown: "combobox",
  listbox: "combobox",
  menu: "menu",
  menubar: "menu",
  menuitem: "menuitem",
  menubaritem: "menuitem",
  tab: "tab",
  tabitem: "tab",
  table: "table",
  grid: "table",
  row: "row",
  cell: "cell",
  link: "link",
  hyperlink: "link",
  statictext: "text",
  text: "text",
  label: "text",
  heading: "text",
  image: "image",
  img: "image",
  tree: "tree",
  outline: "tree",
  treeitem: "treeitem",
  toolbar: "toolbar",
};

const SENSITIVE_ROLE_TOKENS = new Set(["securetextfield", "passwordfield", "password"]);

export interface RawDesktopBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly w?: number;
  readonly h?: number;
}

export interface RawDesktopNativeId {
  readonly kind?: string;
  readonly value?: string | null;
}

export interface RawDesktopNode {
  readonly ref_id?: string;
  readonly role?: string;
  readonly subrole?: string;
  readonly name?: string | null;
  readonly title?: string | null;
  readonly value?: unknown;
  readonly native_id?: RawDesktopNativeId | string | null;
  readonly identifier?: string | null;
  readonly automation_id?: string | null;
  readonly bounds?: RawDesktopBounds | null;
  readonly enabled?: boolean;
  readonly visible?: boolean;
  readonly focused?: boolean;
  readonly checked?: boolean;
  readonly states?: readonly string[];
  readonly children?: readonly RawDesktopNode[];
  readonly children_count?: number;
}

export interface RefRegistryEntry {
  readonly nativeRef?: string;
  readonly role: CanonicalRole;
  readonly isSensitive: boolean;
  readonly name?: string;
}

export interface NormaliseContext {
  readonly generation: number;
  readonly refMap: Map<string, RefRegistryEntry>;
  nodeCounter: number;
}

/**
 * Strips invisible Unicode bidirectional control characters observed in macOS
 * accessibility values (e.g. Calculator display text in G-S01).
 */
export function stripBidiMarks(input: string): string {
  return input.replace(BIDI_MARKS_RE, "");
}

/**
 * Maps an `agent-desktop` accessibility role (and optional subrole) to a
 * Taskwright `CanonicalRole`.
 */
export function normaliseDesktopRole(rawRole?: string, rawSubrole?: string): CanonicalRole {
  const candidates = [rawSubrole, rawRole];
  for (const raw of candidates) {
    if (!raw) continue;
    const key = raw
      .trim()
      .toLowerCase()
      .replace(/^ax/, "")
      .replace(/[\s-]+/g, "");
    const mapped = DESKTOP_ROLE_MAP[key];
    if (mapped) {
      return mapped;
    }
  }
  return "custom";
}

function extractNativeId(raw: RawDesktopNode): { value?: string; kind?: string } {
  if (typeof raw.native_id === "string" && raw.native_id.length > 0) {
    return { value: raw.native_id };
  }
  if (raw.native_id && typeof raw.native_id === "object") {
    const value =
      typeof raw.native_id.value === "string" && raw.native_id.value.length > 0 ? raw.native_id.value : undefined;
    const kind =
      typeof raw.native_id.kind === "string" && raw.native_id.kind.length > 0 ? raw.native_id.kind : undefined;
    if (value !== undefined) {
      return { value, ...(kind !== undefined ? { kind } : {}) };
    }
  }
  if (typeof raw.identifier === "string" && raw.identifier.length > 0) {
    return { value: raw.identifier };
  }
  if (typeof raw.automation_id === "string" && raw.automation_id.length > 0) {
    return { value: raw.automation_id };
  }
  return {};
}

export function isSensitiveDesktopNode(raw: RawDesktopNode): boolean {
  if ((raw.states ?? []).some((s) => s.toLowerCase() === "secure")) {
    return true;
  }
  const nativeId = extractNativeId(raw).value;
  const tokens = [raw.role, raw.subrole, nativeId, raw.identifier, raw.automation_id]
    .filter((v): v is string => typeof v === "string")
    .map((v) =>
      v
        .toLowerCase()
        .replace(/^ax/, "")
        .replace(/[\s_-]+/g, ""),
    );

  for (const token of tokens) {
    if (SENSITIVE_ROLE_TOKENS.has(token) || token.includes("securetext") || token.includes("password")) {
      return true;
    }
  }
  return false;
}

export function normaliseBounds(raw?: RawDesktopBounds | null): Rect | undefined {
  if (!raw || typeof raw.x !== "number" || typeof raw.y !== "number") {
    return undefined;
  }
  const w = typeof raw.w === "number" ? raw.w : raw.width;
  const h = typeof raw.h === "number" ? raw.h : raw.height;
  if (typeof w !== "number" || typeof h !== "number" || w < 0 || h < 0) {
    return undefined;
  }
  return { x: raw.x, y: raw.y, w, h };
}

function normaliseTextValue(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw === "string") {
    return stripBidiMarks(raw);
  }
  if (typeof raw === "number" || typeof raw === "boolean") {
    return String(raw);
  }
  return undefined;
}

/**
 * Converts a raw `agent-desktop` accessibility tree into a canonical Taskwright `UiNode`
 * tree and registers generation-tagged refs in `ctx.refMap`.
 */
export function normaliseDesktopTree(raw: RawDesktopNode, ctx: NormaliseContext): UiNode {
  const role = normaliseDesktopRole(raw.role, raw.subrole);
  const sensitive = isSensitiveDesktopNode(raw);

  let ref: string;
  if (raw.ref_id && raw.ref_id.trim().length > 0) {
    // Strip leading '@' if present so our generation-tagged ref is clean and deterministic.
    const cleanNative = raw.ref_id.replace(/^@/, "");
    ref = `@g${ctx.generation}:${cleanNative}`;
  } else {
    ctx.nodeCounter += 1;
    ref = `@g${ctx.generation}:n${ctx.nodeCounter}`;
  }

  // Ensure uniqueness even if an upstream tree ever repeated a ref_id.
  if (ctx.refMap.has(ref)) {
    ctx.nodeCounter += 1;
    ref = `${ref}#${ctx.nodeCounter}`;
  }

  const rawName = raw.name ?? raw.title;
  const name = typeof rawName === "string" && rawName.length > 0 ? stripBidiMarks(rawName) : undefined;

  const nativeId = extractNativeId(raw);
  const automationId = nativeId.value;

  const rawValue = normaliseTextValue(raw.value);
  const value = sensitive && rawValue !== undefined && rawValue.length > 0 ? "[REDACTED]" : rawValue;

  const stateList = new Set((raw.states ?? []).map((s) => s.toLowerCase()));
  const enabled = raw.enabled ?? !stateList.has("disabled");
  const visible = raw.visible ?? !stateList.has("hidden");
  const focused = raw.focused ?? stateList.has("focused");
  const checked =
    typeof raw.checked === "boolean"
      ? raw.checked
      : stateList.has("checked")
        ? true
        : role === "checkbox" || role === "radio"
          ? false
          : undefined;

  ctx.refMap.set(ref, {
    ...(raw.ref_id !== undefined ? { nativeRef: raw.ref_id } : {}),
    role,
    isSensitive: sensitive,
    ...(name !== undefined ? { name } : {}),
  });

  const children = raw.children?.map((child) => normaliseDesktopTree(child, ctx));
  const hasChildren = (children !== undefined && children.length > 0) || (raw.children_count ?? 0) > 0;
  const bounds = normaliseBounds(raw.bounds);

  const nativeAttrs: Record<string, unknown> = {};
  if (raw.role) nativeAttrs["rawRole"] = raw.role;
  if (raw.subrole) nativeAttrs["rawSubrole"] = raw.subrole;
  if (raw.ref_id) nativeAttrs["nativeRef"] = raw.ref_id;
  if (nativeId.kind) nativeAttrs["nativeIdKind"] = nativeId.kind;
  if (typeof raw.children_count === "number") nativeAttrs["childrenCount"] = raw.children_count;

  const node: UiNode = {
    ref,
    role,
    ...(name !== undefined ? { name } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(automationId !== undefined ? { automationId } : {}),
    ...(bounds !== undefined ? { bounds } : {}),
    states: {
      enabled,
      visible,
      focused,
      ...(checked !== undefined ? { checked } : {}),
    },
    hasChildren,
    ...(children !== undefined && children.length > 0 ? { children } : {}),
    ...(Object.keys(nativeAttrs).length > 0 ? { nativeAttrs } : {}),
  };

  return node;
}

export function isSecretRef(value: unknown): value is SecretRef {
  return (
    typeof value === "object" &&
    value !== null &&
    "$secret" in value &&
    typeof (value as { $secret?: unknown }).$secret === "string"
  );
}

/**
 * Returns a log-safe copy of an `ActionRequest` with any `SecretRef` redacted (Threat Model T1).
 */
export function redactActionForEvent(action: ActionRequest): Record<string, unknown> {
  if (action.kind === "fill") {
    return {
      kind: action.kind,
      clear: action.clear,
      value: isSecretRef(action.value) ? `[REDACTED:$secret:${action.value.$secret}]` : action.value,
    };
  }
  if (action.kind === "type") {
    return {
      kind: action.kind,
      delayMs: action.delayMs,
      text: isSecretRef(action.text) ? `[REDACTED:$secret:${action.text.$secret}]` : action.text,
    };
  }
  return { ...action };
}

/**
 * Auto-routing score for `agent-desktop` (native desktop targets).
 */
export function scoreDesktopTarget(target: TargetDescriptor): number {
  if (target.kind === "desktop") {
    return 100;
  }
  return 0;
}

/**
 * Maps an `agent-desktop` error code to a canonical Taskwright `ActionErrorCode`
 * and retryability flag.
 */
export function mapAgentDesktopError(rawCode?: string): { code: ActionErrorCode; retryable: boolean } {
  const upper = (rawCode ?? "").toUpperCase();
  switch (upper) {
    case "STALE_REF":
    case "REF_NOT_FOUND":
    case "ELEMENT_NOT_FOUND":
    case "AMBIGUOUS_TARGET":
      return { code: "STALE_REF", retryable: true };
    case "WINDOW_NOT_FOUND":
    case "APP_NOT_FOUND":
    case "TARGET_NOT_FOUND":
      return { code: "TARGET_NOT_FOUND", retryable: false };
    case "PERMISSION_DENIED":
    case "POLICY_DENIED":
    case "HEADED_REQUIRED":
    case "ACCESSIBILITY_DENIED":
      return { code: "PERMISSION_DENIED", retryable: false };
    case "TIMEOUT":
    case "WAIT_TIMEOUT":
      return { code: "TIMEOUT", retryable: true };
    case "ELEMENT_NOT_ACTIONABLE":
    case "NOT_ACTIONABLE":
      return { code: "ELEMENT_NOT_ACTIONABLE", retryable: true };
    case "UNSUPPORTED":
    case "UNSUPPORTED_ACTION":
    case "ACTION_NOT_SUPPORTED":
      return { code: "UNSUPPORTED_ACTION", retryable: false };
    default:
      return { code: "INTERNAL_ERROR", retryable: false };
  }
}

/**
 * Returns whether an `agent-desktop` error envelope represents a headless-policy refusal
 * (requiring explicit `--headed` opt-in; never auto-escalated by the adapter).
 */
export function isHeadlessPolicyRefusal(err?: AgentDesktopErrorEnvelope): boolean {
  if (!err) return false;
  const upper = (err.code ?? "").toUpperCase();
  if (upper === "POLICY_DENIED" || upper === "HEADED_REQUIRED") return true;
  if (err.recovery?.strategy === "request_explicit_policy_then_retry_original") return true;
  if (typeof err.details?.["headed_required"] === "boolean" && err.details["headed_required"]) return true;
  return false;
}

/**
 * Maps an `agent-desktop` error envelope to a canonical Taskwright `ActionErrorCode`, retryability,
 * and human-readable message. Headless refusals explicitly explain that `--headed` (`headed: true`) opt-in is required.
 */
export function formatAgentDesktopError(
  err: AgentDesktopErrorEnvelope | undefined,
  fallbackMessage: string,
): { code: ActionErrorCode; retryable: boolean; message: string } {
  const mapped = mapAgentDesktopError(err?.code);
  const rawMessage = err?.message || fallbackMessage;
  if (isHeadlessPolicyRefusal(err)) {
    const needsHint = !rawMessage.includes("--headed");
    const message = needsHint
      ? `${rawMessage} (refused in headless mode; explicit --headed opt-in via createAgentDesktopProvider({ headed: true }) is required)`
      : rawMessage;
    return { code: "PERMISSION_DENIED", retryable: false, message };
  }
  return { code: mapped.code, retryable: mapped.retryable, message: rawMessage };
}
