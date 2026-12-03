import { describe, expect, it } from "vitest";
import type { UiNode } from "@taskwright/protocol";
import { extractFingerprint, findByFingerprint } from "./index.js";

// PH1-T03: healing rung 1 strategies on UI trees, one mutation at a time.

const states = { enabled: true, visible: true, focused: false };
let n = 0;
const field = (name: string, automationId: string, extra: Partial<UiNode> = {}): UiNode => ({
  ref: `@${n++}`,
  role: "textbox",
  name,
  automationId,
  states,
  hasChildren: false,
  ...extra,
});
const text = (name: string): UiNode => ({ ref: `@${n++}`, role: "text", name, states, hasChildren: false });
const group = (name: string, ...children: UiNode[]): UiNode => ({
  ref: `@${n++}`,
  role: "custom",
  name,
  states,
  hasChildren: true,
  children,
});
const form = (...children: UiNode[]): UiNode => ({
  ref: `@${n++}`,
  role: "window",
  name: "Invoices",
  states,
  hasChildren: true,
  children,
});

const original = () => {
  const invoice = field("Invoice Number", "invoice-number");
  const root = form(
    group("Details", text("Header"), invoice, field("Amount", "invoice-amount")),
    field("Notes", "notes"),
  );
  return { root, fingerprint: extractFingerprint(root, invoice.ref, { selector: "id=invoice-number", driver: "d" }) };
};

describe("findByFingerprint (PH1-T03)", () => {
  it("heals a renamed id by the accessible name", () => {
    const { fingerprint } = original();
    const renamed = field("Invoice Number", "invoice-no");
    const root = form(group("Details", text("Header"), renamed, field("Amount", "invoice-amount")));
    expect(findByFingerprint(root, fingerprint)).toEqual({ node: renamed, strategy: "name" });
  });

  it("heals a changed label by the automation id", () => {
    const { fingerprint } = original();
    const relabelled = field("Invoice #", "invoice-number");
    const root = form(group("Details", text("Header"), relabelled));
    expect(findByFingerprint(root, fingerprint)).toEqual({ node: relabelled, strategy: "automation-id" });
  });

  it("heals a moved field (new parent, new position, new id) by its name", () => {
    const { fingerprint } = original();
    const moved = field("Invoice Number", "inv");
    const root = form(
      group("Details", field("Amount", "invoice-amount")),
      field("Notes", "notes"),
      group("Reference", moved),
    );
    expect(findByFingerprint(root, fingerprint)).toEqual({ node: moved, strategy: "name" });
  });

  it("falls back to nearby anchors, then to the structural path, for a field whose name barely changed", () => {
    const { fingerprint } = original();
    const anchored = field("Invoice No.", "x1");
    const byAnchors = form(group("Details", text("Header"), anchored), field("Other", "x2"));
    expect(findByFingerprint(byAnchors, fingerprint)).toEqual({ node: anchored, strategy: "anchors" });

    const samePlace = field("Invoice No.", "x1");
    const byPath = form(group("Elsewhere", samePlace));
    expect(findByFingerprint(byPath, { ...fingerprint, anchors: [] })).toEqual({
      node: samePlace,
      strategy: "structural-path",
    });
  });

  it("never lets anchors or position alone pick a field with an unrelated name (PH1-T04 finding)", () => {
    const { fingerprint } = original();
    // The invoice field was removed; the amount field now sits in its place, next to the same anchors.
    const root = form(group("Details", text("Header"), field("Amount", "invoice-amount")));
    expect(findByFingerprint(root, fingerprint)).toBeUndefined();
    expect(
      findByFingerprint(form(group("Elsewhere", field("Ref", "x1"))), { ...fingerprint, anchors: [] }),
    ).toBeUndefined();
  });

  it("refuses ambiguity: two fields with the recorded name are never resolved by a weaker clue", () => {
    const { fingerprint } = original();
    const root = form(
      group("Details", text("Header"), field("Invoice Number", "invoice-no"), field("Invoice Number", "copy")),
    );
    expect(findByFingerprint(root, fingerprint)).toBeUndefined();
  });

  it("never heals to a node with another role", () => {
    const { fingerprint } = original();
    const button: UiNode = {
      ref: "@b",
      role: "button",
      name: "Invoice Number",
      automationId: "invoice-number",
      states,
      hasChildren: false,
    };
    expect(findByFingerprint(form(button), fingerprint)).toBeUndefined();
  });
});
