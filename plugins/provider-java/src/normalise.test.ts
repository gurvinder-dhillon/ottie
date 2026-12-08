// SPDX-License-Identifier: Apache-2.0
import { UiNodeSchema } from "@ottie-ai/protocol";
import { describe, expect, it } from "vitest";
import { normaliseTree } from "./normalise.js";
import type { AgentNode } from "./normalise.js";

const root: AgentNode = {
  ref: "1#f0",
  role: "frame",
  name: "App",
  states: ["enabled", "showing", "focused"],
  bounds: { x: 100, y: 50, width: 400, height: 300 },
  window: { id: 1, title: "App", bounds: { x: 100, y: 50, width: 400, height: 300 } },
  children: [
    {
      ref: "1/0#a1",
      role: "text",
      name: "Invoice number",
      componentName: "invoiceNumber",
      className: "javax.swing.JTextField",
      value: "INV-7",
      states: ["enabled", "showing"],
      bounds: { x: 110, y: 60, width: 200, height: 20 },
    },
    { ref: "1/1#b2", role: "password text", name: "Secret", value: null, masked: true, states: ["enabled"] },
    { ref: "1/2#c3", role: "check box", name: "Urgent", states: ["enabled", "checked"] },
    {
      ref: "1/3#d4",
      role: "table",
      states: [],
      children: [{ ref: "1/3/0#e5", role: "label", name: "INV-1", states: [] }],
    },
    {
      ref: "1/4#f6",
      role: "tree",
      states: [],
      children: [
        {
          ref: "1/4/0#a7",
          role: "label",
          name: "Accounts",
          states: ["expandable", "collapsed"],
          children: [{ ref: "1/4/0/0#b8", role: "label", name: "ACME", states: [] }],
        },
      ],
    },
    { ref: "1/5#c9", role: "some new role", states: [] },
  ],
};

describe("normaliseTree", () => {
  const tree = normaliseTree(root);
  const kids = tree.children ?? [];

  it("produces canonical nodes", () => {
    expect(UiNodeSchema.parse(tree)).toBeTruthy();
    expect(tree.role).toBe("window");
    expect(tree.states).toMatchObject({ enabled: true, visible: true, focused: true });
  });

  it("maps getName() to automationId and makes bounds window-relative", () => {
    expect(kids[0]).toMatchObject({
      role: "textbox",
      name: "Invoice number",
      automationId: "invoiceNumber",
      value: "INV-7",
      bounds: { x: 10, y: 10, w: 200, h: 20 },
    });
  });

  it("never carries a password field's value", () => {
    expect(kids[1]?.value).toBeUndefined();
    expect(kids[1]?.nativeAttrs?.["masked"]).toBe(true);
  });

  it("maps checked state, table cells and tree items, and unknown roles to custom", () => {
    expect(kids[2]).toMatchObject({ role: "checkbox", states: { checked: true } });
    expect(kids[3]?.children?.[0]).toMatchObject({ role: "cell", name: "INV-1" });
    expect(kids[4]?.children?.[0]).toMatchObject({ role: "treeitem", nativeAttrs: { expanded: false } });
    expect(kids[4]?.children?.[0]?.children?.[0]).toMatchObject({ role: "treeitem", name: "ACME" });
    expect(kids[5]?.role).toBe("custom");
  });

  it("honours maxDepth", () => {
    const shallow = normaliseTree(root, { maxDepth: 1 });
    expect(shallow.children?.[3]?.children).toBeUndefined();
    expect(shallow.children?.[3]?.hasChildren).toBe(true);
  });
});
