// SPDX-License-Identifier: Apache-2.0
// Maps the Java agent's tree onto Ottie's canonical UiNode, so locators, healing and traces work unchanged.
// Bounds become window-relative (the target's coordinates, as screenshots use). `getName()` becomes the
// `automationId`, so `id=invoiceNumber` finds a component by its Swing name.

import type { CanonicalRole, Rect, UiNode } from "@ottie-ai/protocol";

/** A node as the agent sends it (protocol 1). */
export interface AgentNode {
  readonly ref: string;
  readonly role?: string | null;
  readonly name?: string | null;
  readonly description?: string | null;
  readonly value?: string | null;
  readonly masked?: boolean;
  readonly componentName?: string | null;
  readonly className?: string | null;
  readonly states?: readonly string[];
  readonly bounds?: { x: number; y: number; width: number; height: number } | null;
  readonly actions?: readonly string[];
  readonly editable?: boolean;
  readonly selectable?: boolean;
  readonly children?: readonly AgentNode[];
  readonly window?: AgentWindow;
  readonly truncated?: boolean;
}

export interface AgentWindow {
  readonly id: number;
  readonly title?: string | null;
  readonly modal?: boolean;
  readonly focused?: boolean;
  readonly className?: string;
  readonly bounds?: { x: number; y: number; width: number; height: number } | null;
}

/** Java accessible roles (`AccessibleRole.toDisplayString(Locale.US)`) to canonical roles. */
const ROLES: Readonly<Record<string, CanonicalRole>> = {
  frame: "window",
  window: "window",
  dialog: "dialog",
  "option pane": "dialog",
  "push button": "button",
  "toggle button": "button",
  text: "textbox",
  "password text": "textbox",
  "text area": "textbox",
  paragraph: "textbox",
  "check box": "checkbox",
  "radio button": "radio",
  "combo box": "combobox",
  menu: "menu",
  "popup menu": "menu",
  "menu bar": "menu",
  "menu item": "menuitem",
  "check box menu item": "menuitem",
  "radio button menu item": "menuitem",
  "page tab": "tab",
  table: "table",
  "table cell": "cell",
  label: "text",
  hyperlink: "link",
  icon: "image",
  tree: "tree",
  "tool bar": "toolbar",
};

function roleOf(raw: AgentNode, parent: CanonicalRole | undefined): CanonicalRole {
  if (parent === "table") return "cell"; // table children are cells, whatever their renderer is
  if (parent === "tree" || parent === "treeitem") return "treeitem";
  return (raw.role && ROLES[raw.role]) || "custom";
}

function rect(b: AgentNode["bounds"], origin: { x: number; y: number }): Rect | undefined {
  if (!b || !(b.width >= 0) || !(b.height >= 0)) return undefined;
  return { x: b.x - origin.x, y: b.y - origin.y, w: b.width, h: b.height };
}

export interface NormaliseOptions {
  /** Stop below this depth (the root is depth 0). */
  readonly maxDepth?: number;
}

/** The agent's window tree as a canonical UiNode tree. */
export function normaliseTree(root: AgentNode, opts: NormaliseOptions = {}): UiNode {
  const wb = root.window?.bounds ?? root.bounds ?? null;
  const origin = wb ? { x: wb.x, y: wb.y } : { x: 0, y: 0 };
  return normaliseNode(root, undefined, origin, 0, opts.maxDepth);
}

function normaliseNode(
  raw: AgentNode,
  parent: CanonicalRole | undefined,
  origin: { x: number; y: number },
  depth: number,
  maxDepth: number | undefined,
): UiNode {
  const role = roleOf(raw, parent);
  const states = new Set(raw.states ?? []);
  const kids = raw.children ?? [];
  const bounds = rect(raw.bounds, origin);
  const checkable = states.has("checked") || role === "checkbox" || role === "radio";
  const name = raw.name ?? (role === "window" || role === "dialog" ? raw.window?.title : undefined) ?? undefined;
  const nativeAttrs: Record<string, unknown> = {
    javaRole: raw.role ?? undefined,
    className: raw.className ?? undefined,
  };
  if (raw.masked) nativeAttrs["masked"] = true;
  if (raw.description) nativeAttrs["description"] = raw.description;
  if (raw.actions?.length) nativeAttrs["actions"] = raw.actions;
  if (states.has("expandable")) nativeAttrs["expanded"] = states.has("expanded");
  if (states.has("selected")) nativeAttrs["selected"] = true;
  const node: UiNode = {
    ref: raw.ref,
    role,
    ...(name ? { name } : {}),
    ...(raw.value !== null && raw.value !== undefined && !raw.masked ? { value: raw.value } : {}),
    ...(raw.componentName ? { automationId: raw.componentName } : {}),
    ...(bounds ? { bounds } : {}),
    states: {
      enabled: states.has("enabled"),
      visible: states.has("showing"),
      focused: states.has("focused"),
      ...(checkable ? { checked: states.has("checked") } : {}),
    },
    hasChildren: kids.length > 0,
    nativeAttrs: Object.fromEntries(Object.entries(nativeAttrs).filter(([, v]) => v !== undefined)),
  };
  if (kids.length > 0 && (maxDepth === undefined || depth < maxDepth)) {
    node.children = kids.map((k) => normaliseNode(k, role, origin, depth + 1, maxDepth));
  }
  return node;
}

/** Finds a node by ref in a canonical tree. */
export function findByRef(root: UiNode, ref: string): UiNode | undefined {
  if (root.ref === ref) return root;
  for (const c of root.children ?? []) {
    const f = findByRef(c, ref);
    if (f) return f;
  }
  return undefined;
}
