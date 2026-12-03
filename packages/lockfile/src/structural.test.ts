import { describe, expect, it } from "vitest";
import type { UiNode } from "@taskwright/protocol";
import { extractFingerprint, findByFingerprint, findByStructure, textSimilarity } from "./index.js";

// PH1-T04 healing rung 2: a seeded mutation set of layout changes. Each case records a fingerprint on a generated form,
// applies layout mutations that also break the target's id and label (so rung 1 cannot help), and checks what rung 2
// picks: the target (healed), another node (WRONG) or nothing. Success and wrong-heal rates are printed for CI.

const states = { enabled: true, visible: true, focused: false };

/** Small deterministic PRNG (mulberry32), so the mutation set is identical on every run. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates with the seeded PRNG: the same order on every engine (`sort(() => random - 0.5)` is not). */
function shuffle<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const LABELS = [
  "Invoice Number",
  "Amount",
  "Currency",
  "Due Date",
  "Vendor Name",
  "Vendor Email",
  "Cost Centre",
  "Purchase Order",
  "Tax Rate",
  "Discount",
  "Notes",
  "Department",
  "Approver",
  "Payment Terms",
  "Bank Account",
  "Reference",
  "Shipping Address",
  "Billing Address",
  "Contact Phone",
  "Project Code",
];
const SECTIONS = ["Details", "Vendor", "Payment", "Shipping", "Approval"];
const REWORD: Record<string, string> = {}; // label -> reworded label, filled lazily
const ROLES: UiNode["role"][] = ["textbox", "textbox", "textbox", "combobox", "checkbox"];

let refs = 0;
const ref = () => `@n${refs++}`;
const leaf = (role: UiNode["role"], name: string, automationId?: string): UiNode => ({
  ref: ref(),
  role,
  name,
  ...(automationId ? { automationId } : {}),
  states,
  hasChildren: false,
});
const box = (role: UiNode["role"], name: string, children: UiNode[]): UiNode => ({
  ref: ref(),
  role,
  name,
  states,
  hasChildren: children.length > 0,
  children,
});
const id = (label: string) => label.toLowerCase().replace(/\s+/g, "-");

function generateForm(next: () => number): UiNode {
  const labels = shuffle(LABELS, next);
  const sections = SECTIONS.slice(0, 2 + Math.floor(next() * 3)).map((title) => {
    const fields = labels.splice(0, 3 + Math.floor(next() * 4)).map((label) => {
      const role = ROLES[Math.floor(next() * ROLES.length)] ?? "textbox";
      return leaf(role, label, id(label));
    });
    return box("custom", title, [leaf("text", title), ...fields]);
  });
  return box("window", "Invoices", [...sections, leaf("button", "Submit"), leaf("button", "Cancel")]);
}

function clone(node: UiNode): UiNode {
  return { ...node, ...(node.children ? { children: node.children.map(clone) } : {}) };
}

function find(
  root: UiNode,
  test: (n: UiNode, parent?: UiNode) => boolean,
  parent?: UiNode,
): { node: UiNode; parent?: UiNode } | undefined {
  if (test(root, parent)) return { node: root, ...(parent ? { parent } : {}) };
  for (const child of root.children ?? []) {
    const hit = find(child, test, root);
    if (hit) return hit;
  }
  return undefined;
}

function reword(label: string): string {
  REWORD[label] ??=
    label.replace("Number", "No.").replace("Name", "").replace("Address", "Addr.").replace(/ /, "  ") +
    (label.length % 2 ? " (required)" : "");
  return REWORD[label].trim();
}

type Kind = "wrap" | "reorder" | "insert" | "move-section" | "rename-heading";
const KINDS: Kind[] = ["wrap", "reorder", "insert", "move-section", "rename-heading"];

/** Applies `kind` to the tree around `targetRef`. Every case also renames the target's id and rewords its label. */
function mutate(root: UiNode, targetRef: string, kind: Kind, next: () => number): void {
  const at = find(root, (n) => n.ref === targetRef);
  if (!at?.parent) return;
  const section = at.parent;
  const kids = section.children as UiNode[];
  switch (kind) {
    case "wrap": {
      const i = kids.indexOf(at.node);
      kids.splice(i, 1, box("custom", "", [at.node]));
      break;
    }
    case "reorder": {
      const others = kids.map((_, i) => i).filter((i) => kids[i] !== at.node && i > 0);
      const [a, b] = [others[Math.floor(next() * others.length)], others[Math.floor(next() * others.length)]];
      if (a !== undefined && b !== undefined) [kids[a], kids[b]] = [kids[b] as UiNode, kids[a] as UiNode];
      break;
    }
    case "insert":
      kids.splice(
        1 + Math.floor(next() * (kids.length - 1)),
        0,
        leaf("textbox", "Internal Comment", "internal-comment"),
      );
      break;
    case "move-section": {
      const top = root.children as UiNode[];
      const i = top.indexOf(section);
      if (i >= 0) top.push(...top.splice(i, 1));
      break;
    }
    case "rename-heading": {
      const heading = kids[0];
      if (heading?.role === "text") kids[0] = { ...heading, name: `${heading.name} information` };
      break;
    }
  }
  // Rung 1 must not be able to help: the id and the label of the target change too.
  Object.assign(at.node, { automationId: `f${Math.floor(next() * 1e6)}`, name: reword(at.node.name ?? "") });
}

describe("healing rung 2: structural diff against the last good layout (PH1-T04)", () => {
  it("text and sequence similarity behave sensibly", () => {
    expect(textSimilarity("Invoice Number", "Invoice Number")).toBe(1);
    expect(textSimilarity("Invoice Number", "Invoice No.")).toBeGreaterThan(0.5);
    expect(textSimilarity("Invoice Number", "Bank Account")).toBeLessThan(0.3);
  });

  it("mutation set: heals layout changes with no wrong heals, and never heals a removed target", () => {
    const next = rng(20261203);
    const perKind = new Map<string, { cases: number; healed: number; wrong: number; none: number }>();
    const tally = (kind: string, outcome: "healed" | "wrong" | "none") => {
      const t = perKind.get(kind) ?? { cases: 0, healed: 0, wrong: 0, none: 0 };
      t.cases++;
      t[outcome]++;
      perKind.set(kind, t);
    };
    let rung1Helped = 0;
    let rung1Wrong = 0;
    let rung1WrongRemoved = 0;
    const byStrategy: Record<string, number> = {};

    for (let form = 0; form < 40; form++) {
      const original = generateForm(next);
      const targets: UiNode[] = [];
      find(original, (n) => {
        if (["textbox", "combobox", "checkbox"].includes(n.role)) targets.push(n);
        return false;
      });
      for (const target of targets) {
        const fingerprint = extractFingerprint(original, target.ref, {
          selector: `id=${target.automationId}`,
          driver: "d",
        });
        // Two or three layout mutations at once, as a redesign would bring.
        const kinds = shuffle(KINDS, next).slice(0, 2 + Math.floor(next() * 2));
        const label = kinds.join("+");
        const changed = clone(original);
        for (const kind of kinds) mutate(changed, target.ref, kind, next);
        const r1 = findByFingerprint(changed, fingerprint);
        if (r1) rung1Helped++;
        if (r1 && r1.node.ref !== target.ref) {
          rung1Wrong++;
          byStrategy[r1.strategy] = (byStrategy[r1.strategy] ?? 0) + 1;
        }
        const match = findByStructure(changed, fingerprint);
        tally(
          label.split("+").length === 3 ? "3 mutations" : "2 mutations",
          !match ? "none" : match.node.ref === target.ref ? "healed" : "wrong",
        );
        for (const kind of kinds) tally(kind, !match ? "none" : match.node.ref === target.ref ? "healed" : "wrong");

        // The same redesign, but the target was removed: any heal would be a wrong one.
        const removed = clone(changed);
        const at = find(removed, (n) => n.ref === target.ref);
        if (at?.parent?.children) at.parent.children.splice(at.parent.children.indexOf(at.node), 1);
        const ghost = findByStructure(removed, fingerprint);
        const r1Removed = findByFingerprint(removed, fingerprint);
        if (r1Removed) {
          console.log(
            "[PH1-T04 rung 1 wrong on removed target]",
            kinds.join("+"),
            JSON.stringify(fingerprint.name),
            "->",
            JSON.stringify(r1Removed.node.name),
            r1Removed.strategy,
          );
          rung1WrongRemoved++;
          byStrategy[`removed/${r1Removed.strategy}`] = (byStrategy[`removed/${r1Removed.strategy}`] ?? 0) + 1;
        }
        tally("target removed", ghost ? "wrong" : "none");
      }
    }

    const rows = [...perKind.entries()].map(([kind, t]) => ({
      kind,
      ...t,
      success: Number((t.healed / Math.max(1, t.cases - (kind === "target removed" ? t.cases : 0) || 1)).toFixed(3)),
    }));
    const total = rows
      .filter((r) => r.kind.endsWith("mutations"))
      .reduce((acc, r) => ({ cases: acc.cases + r.cases, healed: acc.healed + r.healed, wrong: acc.wrong + r.wrong }), {
        cases: 0,
        healed: 0,
        wrong: 0,
      });
    const removed = perKind.get("target removed");
    console.log(
      `[PH1-T04 mutation set] cases=${total.cases} healed=${total.healed} (${((100 * total.healed) / total.cases).toFixed(1)}%) ` +
        `wrong=${total.wrong} none=${total.cases - total.healed - total.wrong} | target removed: ${removed?.cases} cases, ` +
        `wrong=${removed?.wrong} | rung 1 on the same cases: matched ${rung1Helped}, wrong ${rung1Wrong}, ` +
        `wrong on removed targets ${rung1WrongRemoved}`,
    );
    console.table(rows);
    console.log("[PH1-T04] rung 1 wrong heals by strategy", JSON.stringify(byStrategy));

    expect(total.cases).toBeGreaterThan(300);
    expect(total.wrong).toBe(0); // a wrong heal acts on the wrong element: never acceptable
    expect(removed?.wrong).toBe(0);
    expect(rung1Wrong).toBe(0); // rung 1 runs first in production: it must not pick wrong elements either
    expect(rung1WrongRemoved).toBe(0);
    expect(total.healed / total.cases).toBeGreaterThanOrEqual(0.8);
  }, 60_000); // ~1,100 cases with alignment scoring: well under a second locally, a few seconds on hosted runners
});
