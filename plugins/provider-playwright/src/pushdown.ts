// SPDX-License-Identifier: Apache-2.0
// Locator pushdown (ADR-006 §3, PH1-T30): Taskwright selectors resolve through Playwright's own locator engine on
// web targets (`getByRole`, `getByText`, test ids), reusing its accessible-name computation, ARIA role mapping and
// hidden-element rules instead of our snapshot matcher. A selector Playwright has no equivalent for (roles `text`,
// `window`, `custom`) returns `undefined`, and the locator engine falls back to snapshot matching.

import type { Locator, Page } from "playwright";
import type { CanonicalRole, ParsedSelector, SelectorSegment, UiNode } from "@taskwright/protocol";
import { normaliseDomRole } from "./normalise.js";

type AriaRole = Parameters<Page["getByRole"]>[0];

/** Canonical roles and the ARIA roles they stand for (the inverse of the snapshot's role mapping). */
const ARIA_ROLES: Partial<Record<CanonicalRole, readonly AriaRole[]>> = {
  button: ["button"],
  textbox: ["textbox", "searchbox", "spinbutton"],
  checkbox: ["checkbox", "switch"],
  radio: ["radio"],
  combobox: ["combobox", "listbox"],
  link: ["link"],
  menu: ["menu", "menubar"],
  menuitem: ["menuitem", "menuitemcheckbox", "menuitemradio"],
  tab: ["tab"],
  table: ["table", "grid"],
  row: ["row"],
  cell: ["cell", "gridcell", "columnheader", "rowheader"],
  dialog: ["dialog", "alertdialog"],
  image: ["img"],
  tree: ["tree"],
  treeitem: ["treeitem"],
  toolbar: ["toolbar"],
};

type Scope = Page | Locator;

function cssString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function anyOf(locators: Locator[]): Locator | undefined {
  const [first, ...rest] = locators;
  return first && rest.reduce((all, next) => all.or(next), first);
}

function segmentLocator(scope: Scope, segment: SelectorSegment): Locator | undefined {
  const parts: Locator[] = [];
  if (segment.role !== undefined) {
    const roles = ARIA_ROLES[segment.role];
    if (!roles) return undefined; // no ARIA equivalent: let the snapshot matcher handle it
    const options = segment.name !== undefined ? { name: segment.name, exact: segment.nameExact === true } : undefined;
    const byRole = anyOf(roles.map((role) => scope.getByRole(role, options)));
    if (!byRole) return undefined;
    parts.push(byRole);
  } else if (segment.name !== undefined) {
    return undefined; // a name without a role has no direct Playwright equivalent
  }
  if (segment.text !== undefined) parts.push(scope.getByText(segment.text, { exact: segment.textExact === true }));
  if (segment.automationId !== undefined) {
    const id = cssString(segment.automationId);
    parts.push(scope.locator(`[data-testid=${id}]`).or(scope.locator(`[id=${id}]`)));
  }
  const [first, ...rest] = parts;
  if (!first) return undefined;
  const combined = rest.reduce((all, next) => all.and(next), first);
  return segment.nth !== undefined ? combined.nth(segment.nth) : combined;
}

/** Translates a parsed selector into a Playwright locator, or `undefined` when part of it cannot be pushed down. */
export function toPlaywrightLocator(page: Page, selector: ParsedSelector): Locator | undefined {
  let scope: Scope = page;
  for (const segment of selector.segments) {
    const next = segmentLocator(scope, segment);
    if (!next) return undefined;
    scope = next;
  }
  return scope === page ? undefined : (scope as Locator);
}

export interface PushdownNode {
  readonly node: UiNode;
  readonly sensitive: boolean;
}

/**
 * Describes up to `limit` elements a locator matches now (no waiting: the locator engine polls), tagging each with a
 * ref the driver's `perform` accepts. Sensitive fields (passwords) carry no value.
 */
export async function describeMatches(locator: Locator, mintRef: () => string, limit = 50): Promise<PushdownNode[]> {
  const count = Math.min(await locator.count(), limit);
  const out: PushdownNode[] = [];
  for (let i = 0; i < count; i++) {
    const element = locator.nth(i);
    const ref = mintRef();
    const facts = await element.evaluate((el, newRef) => {
      el.setAttribute("data-tw-ref", newRef);
      const input = el as HTMLInputElement;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") ?? "").toLowerCase();
      const sensitive = el.getAttribute("data-tw-sensitive") === "true" || (tag === "input" && type === "password");
      const label =
        el.getAttribute("aria-label") ??
        (input.labels && input.labels.length > 0 ? (input.labels[0]?.textContent ?? undefined) : undefined) ??
        el.getAttribute("title") ??
        (tag === "input" || tag === "textarea" ? (el.getAttribute("placeholder") ?? undefined) : undefined) ??
        el.textContent ??
        undefined;
      const rect = el.getBoundingClientRect();
      return {
        tag,
        type,
        ariaRole: el.getAttribute("role") ?? undefined,
        name: label?.replace(/\s+/g, " ").trim().slice(0, 200) || undefined,
        value: !sensitive && "value" in el && typeof input.value === "string" ? input.value : undefined,
        checked: type === "checkbox" || type === "radio" ? input.checked : undefined,
        automationId: el.getAttribute("data-testid") ?? el.getAttribute("id") ?? undefined,
        focused: document.activeElement === el,
        disabled: ("disabled" in el && Boolean(input.disabled)) || el.getAttribute("aria-disabled") === "true",
        sensitive,
        bounds: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      };
    }, ref);
    const visible = await element.isVisible();
    out.push({
      sensitive: facts.sensitive,
      node: {
        ref,
        role: normaliseDomRole(facts.tag, facts.type, facts.ariaRole),
        ...(facts.name !== undefined ? { name: facts.name } : {}),
        ...(facts.value !== undefined ? { value: facts.value } : {}),
        ...(facts.automationId !== undefined ? { automationId: facts.automationId } : {}),
        states: {
          enabled: !facts.disabled,
          visible,
          focused: facts.focused,
          ...(facts.checked !== undefined ? { checked: facts.checked } : {}),
        },
        bounds: facts.bounds,
        hasChildren: false,
      },
    });
  }
  return out;
}
