import type { ActionRequest, CanonicalRole, SecretRef, TargetDescriptor } from "@taskwright/protocol";

const ARIA_ROLE_MAP: Readonly<Record<string, CanonicalRole>> = {
  window: "window",
  dialog: "dialog",
  alertdialog: "dialog",
  button: "button",
  textbox: "textbox",
  searchbox: "textbox",
  spinbutton: "textbox",
  checkbox: "checkbox",
  switch: "checkbox",
  radio: "radio",
  combobox: "combobox",
  listbox: "combobox",
  menu: "menu",
  menubar: "menu",
  menuitem: "menuitem",
  menuitemcheckbox: "menuitem",
  menuitemradio: "menuitem",
  tab: "tab",
  table: "table",
  grid: "table",
  row: "row",
  cell: "cell",
  gridcell: "cell",
  columnheader: "cell",
  rowheader: "cell",
  link: "link",
  img: "image",
  tree: "tree",
  treeitem: "treeitem",
  toolbar: "toolbar",
  heading: "text",
  status: "text",
  alert: "text",
};

/**
 * Maps an HTML tag, optional `<input type>`, and optional explicit ARIA role
 * to a Taskwright `CanonicalRole`.
 */
export function normaliseDomRole(tagName: string, inputType?: string, ariaRole?: string): CanonicalRole {
  if (ariaRole) {
    const mapped = ARIA_ROLE_MAP[ariaRole.trim().toLowerCase()];
    if (mapped) {
      return mapped;
    }
  }

  const tag = tagName.toLowerCase();
  switch (tag) {
    case "a":
      return "link";
    case "button":
      return "button";
    case "textarea":
      return "textbox";
    case "select":
      return "combobox";
    case "dialog":
      return "dialog";
    case "table":
      return "table";
    case "tr":
      return "row";
    case "td":
    case "th":
      return "cell";
    case "img":
      return "image";
    case "menu":
      return "menu";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
    case "p":
    case "span":
    case "label":
      return "text";
    case "input": {
      const type = (inputType ?? "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "button" || type === "submit" || type === "reset") {
        return "button";
      }
      return "textbox";
    }
    default:
      return "custom";
  }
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
 * Returns a log-safe copy of an `ActionRequest` with any `SecretRef` or
 * sensitive field value replaced by `"[REDACTED]"` (Threat Model T1).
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
 * Auto-routing score for Playwright (web and Electron targets).
 */
export function scoreWebTarget(target: TargetDescriptor): number {
  if (target.kind === "web" || target.kind === "electron") {
    return 100;
  }
  return 0;
}
