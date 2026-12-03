import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import type { ActionRequest, ActionResult, DriverProvider, UiNode } from "@taskwright/protocol";
import {
  LocatorTimeoutError,
  SelectorParseError,
  StrictModeViolationError,
  createLocator,
  isActionable,
  matchSelector,
  parseSelector,
} from "./index.js";

function node(ref: string, role: UiNode["role"], extra: Partial<UiNode> = {}): UiNode {
  const children = extra.children;
  return {
    ref,
    role,
    states: { enabled: true, visible: true, focused: false },
    hasChildren: Boolean(children && children.length > 0),
    ...extra,
  };
}

function build2000NodeTree(): { root: UiNode; totalNodes: number } {
  // 1 window + 1 toolbar (10 buttons) + 1 table (248 rows * 8 nodes = 1984) + 1 dialog (4 nodes) = 2000 nodes
  const toolbarButtons: UiNode[] = [];
  for (let i = 0; i < 10; i++) {
    toolbarButtons.push(node(`@b:tb-${i}`, "button", { name: `Tool ${i}` }));
  }

  const rows: UiNode[] = [];
  for (let r = 0; r < 248; r++) {
    const cells: UiNode[] = [];
    for (let c = 0; c < 6; c++) {
      cells.push(
        node(`@b:r${r}-c${c}`, "cell", {
          name: `Cell ${r}-${c}`,
          value: `val-${r}-${c}`,
        }),
      );
    }
    cells.push(
      node(`@b:r${r}-btn`, "button", {
        name: r === 240 ? "Post Invoice" : `Edit ${r}`,
      }),
    );
    rows.push(
      node(`@b:row-${r}`, "row", {
        name: `Row ${r}`,
        children: cells,
      }),
    );
  }

  const dialog = node("@b:dialog", "dialog", {
    name: "Confirm Payment",
    children: [
      node("@b:dlg-text", "text", { name: "Proceed with payment?" }),
      node("@b:dlg-cancel", "button", { name: "Cancel" }),
      node("@b:dlg-ok", "button", { name: "Confirm" }),
    ],
  });

  const root = node("@b:root", "window", {
    name: "ERP Workspace",
    children: [
      node("@b:toolbar", "toolbar", { children: toolbarButtons }),
      node("@b:table", "table", { name: "Invoices", children: rows }),
      dialog,
    ],
  });

  // Count nodes to guarantee exact >= 2,000 size.
  let totalNodes = 0;
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    totalNodes++;
    if (cur.children) {
      for (const ch of cur.children) stack.push(ch);
    }
  }

  return { root, totalNodes };
}

describe("@taskwright/locators", () => {
  describe("parseSelector", () => {
    it("parses chained role, name, text, automationId, and nth locators", () => {
      const parsed = parseSelector("role=dialog[name='Confirm'] >> role=row[nth=1] >> role=button[name~='Post']");
      expect(parsed.segments).toEqual([
        { role: "dialog", name: "Confirm", nameExact: true },
        { role: "row", nth: 1 },
        { role: "button", name: "Post", nameExact: false },
      ]);

      const textSel = parseSelector(`text="Total: $42" >> id=submit-btn`);
      expect(textSel.segments).toEqual([{ text: "Total: $42", textExact: true }, { automationId: "submit-btn" }]);
    });

    it("rejects empty selectors, unknown roles, and unclosed quotes/brackets", () => {
      expect(() => parseSelector("")).toThrow(SelectorParseError);
      expect(() => parseSelector("role=notarole")).toThrow(SelectorParseError);
      expect(() => parseSelector("role=button[name='unterminated")).toThrow(SelectorParseError);
      expect(() => parseSelector("role=button[name='ok'")).toThrow(SelectorParseError);
      expect(() => parseSelector("role=button[nth=-1]")).toThrow(SelectorParseError);
    });
  });

  describe("matchSelector", () => {
    const tree = node("@w:0", "window", {
      name: "App",
      children: [
        node("@d:1", "dialog", {
          name: "Invoice",
          children: [
            node("@r:0", "row", {
              children: [
                node("@c:0", "cell", { name: "Amount", value: "$100" }),
                node("@b:0", "button", { name: "Post" }),
              ],
            }),
            node("@r:1", "row", {
              children: [
                node("@c:1", "cell", { name: "Amount", value: "$250" }),
                node("@b:1", "button", { name: "Post", automationId: "post-2" }),
              ],
            }),
          ],
        }),
      ],
    });

    it("matches chained locators with nth and text/value filters", () => {
      expect(matchSelector(tree, "role=dialog[name='Invoice'] >> role=button[name='Post']").map((n) => n.ref)).toEqual([
        "@b:0",
        "@b:1",
      ]);

      expect(
        matchSelector(tree, "role=dialog[name='Invoice'] >> role=row[nth=1] >> role=button[name='Post']").map(
          (n) => n.ref,
        ),
      ).toEqual(["@b:1"]);

      expect(matchSelector(tree, "text='$250'").map((n) => n.ref)).toEqual(["@c:1"]);

      expect(matchSelector(tree, "id=post-2").map((n) => n.ref)).toEqual(["@b:1"]);
    });

    it("matches a 2,000-node tree in under 2 ms (median)", () => {
      const { root, totalNodes } = build2000NodeTree();
      expect(totalNodes).toBeGreaterThanOrEqual(2000);

      const parsed = parseSelector("role=table[name='Invoices'] >> role=row >> role=button[name='Post Invoice']");

      // Warm up JIT
      for (let i = 0; i < 20; i++) {
        matchSelector(root, parsed);
      }

      const timings: number[] = [];
      for (let i = 0; i < 100; i++) {
        const start = performance.now();
        const found = matchSelector(root, parsed);
        timings.push(performance.now() - start);
        expect(found).toHaveLength(1);
        expect(found[0]?.ref).toBe("@b:r240-btn");
      }

      timings.sort((a, b) => a - b);
      const medianMs = timings[Math.floor(timings.length / 2)] ?? Infinity;
      expect(medianMs).toBeLessThan(2.0);
    });
  });

  describe("Locator auto-wait, actionability, strict mode, and STALE_REF retry", () => {
    it("auto-waits for an element to appear and become visible + enabled", async () => {
      let snapshotCalls = 0;
      const performed: Array<{ ref: string; action: ActionRequest }> = [];

      const driver: DriverProvider = {
        id: "mock",
        capabilities: {
          backgroundActions: true,
          skeletonDrill: false,
          nativeQueryPushdown: false,
          screenshots: false,
        },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => {
          snapshotCalls++;
          if (snapshotCalls === 1) {
            return {
              snapshotId: `s-${snapshotCalls}`,
              root: node("@r", "window", { children: [] }),
            };
          }
          if (snapshotCalls === 2) {
            return {
              snapshotId: `s-${snapshotCalls}`,
              root: node("@r", "window", {
                children: [
                  node("@btn-1", "button", {
                    name: "Submit",
                    states: { enabled: false, visible: true, focused: false },
                  }),
                ],
              }),
            };
          }
          return {
            snapshotId: `s-${snapshotCalls}`,
            root: node("@r", "window", {
              children: [
                node("@btn-1", "button", {
                  name: "Submit",
                  states: { enabled: true, visible: true, focused: false },
                }),
              ],
            }),
          };
        },
        perform: async (_targetId, ref, action): Promise<ActionResult> => {
          performed.push({ ref, action });
          return { ok: true };
        },
      };

      const loc = createLocator(driver, "t1", "role=button[name='Submit']", {
        timeoutMs: 1_000,
        pollIntervalMs: 10,
      });

      const res = await loc.click();
      expect(res.ok).toBe(true);
      expect(snapshotCalls).toBe(3);
      expect(performed).toEqual([{ ref: "@btn-1", action: { kind: "click" } }]);
    });

    it("transparently re-snapshots and retries on STALE_REF", async () => {
      let snapGen = 0;
      let performAttempts = 0;
      const attemptedRefs: string[] = [];

      const driver: DriverProvider = {
        id: "mock",
        capabilities: {
          backgroundActions: true,
          skeletonDrill: false,
          nativeQueryPushdown: false,
          screenshots: false,
        },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => {
          snapGen++;
          return {
            snapshotId: `s-${snapGen}`,
            root: node("@r", "window", {
              children: [node(`@s${snapGen}:btn`, "button", { name: "Save" })],
            }),
          };
        },
        perform: async (_targetId, ref): Promise<ActionResult> => {
          performAttempts++;
          attemptedRefs.push(ref);
          if (performAttempts < 3) {
            return {
              ok: false,
              error: {
                code: "STALE_REF",
                message: "Snapshot invalidated",
                retryable: true,
              },
            };
          }
          return { ok: true, value: "saved" };
        },
      };

      const loc = createLocator(driver, "t1", "role=button[name='Save']", {
        timeoutMs: 1_000,
        pollIntervalMs: 10,
      });

      const res = await loc.click();
      expect(res).toEqual({ ok: true, value: "saved" });
      expect(attemptedRefs).toEqual(["@s1:btn", "@s2:btn", "@s3:btn"]);
    });

    it("throws StrictModeViolationError on multiple matches and LocatorTimeoutError on timeout", async () => {
      const driver: DriverProvider = {
        id: "mock",
        capabilities: {
          backgroundActions: true,
          skeletonDrill: false,
          nativeQueryPushdown: false,
          screenshots: false,
        },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => ({
          snapshotId: "s-1",
          root: node("@r", "window", {
            children: [node("@b1", "button", { name: "Delete" }), node("@b2", "button", { name: "Delete" })],
          }),
        }),
        perform: async () => ({ ok: true }),
      };

      const ambiguous = createLocator(driver, "t1", "role=button[name='Delete']", {
        timeoutMs: 100,
        pollIntervalMs: 10,
      });
      await expect(ambiguous.click()).rejects.toBeInstanceOf(StrictModeViolationError);

      // Narrowing with .nth(1) succeeds.
      expect((await ambiguous.nth(1).click()).ok).toBe(true);

      // Missing element times out.
      const missing = createLocator(driver, "t1", "role=button[name='Missing']", {
        timeoutMs: 60,
        pollIntervalMs: 10,
      });
      await expect(missing.click()).rejects.toBeInstanceOf(LocatorTimeoutError);

      // Actionability helper check.
      expect(
        isActionable(
          node("@x", "button", {
            states: { visible: true, enabled: false, focused: false },
          }),
          "read",
        ),
      ).toBe(true);
      expect(
        isActionable(
          node("@x", "button", {
            states: { visible: true, enabled: false, focused: false },
          }),
          "click",
        ),
      ).toBe(false);
    });
  });

  describe("native query pushdown (PH1-T30)", () => {
    const root = node("@m:root", "window", {
      children: [node("@m:ok", "button", { name: "OK" }), node("@m:status", "text", { name: "Ready" })],
    });
    function pushdownDriver(answer: (selector: string) => UiNode[] | undefined) {
      const calls = { query: 0, snapshot: 0 };
      const driver: DriverProvider = {
        id: "pushdown-mock",
        capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: true, screenshots: false },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => (calls.snapshot++, { snapshotId: "s", root }),
        query: async (_t, parsed) => (calls.query++, answer(parsed.raw)),
        perform: async (): Promise<ActionResult> => ({ ok: true }),
      };
      return { driver, calls };
    }

    it("uses the driver's native query, and takes no snapshot, when the driver can answer", async () => {
      const { driver, calls } = pushdownDriver(() => [node("@m:native", "button", { name: "OK" })]);
      expect(await createLocator(driver, "t", "role=button[name='OK']").count()).toBe(1);
      expect(calls).toEqual({ query: 1, snapshot: 0 });
    });

    it("falls back to snapshot matching when the driver returns undefined", async () => {
      const { driver, calls } = pushdownDriver(() => undefined);
      expect(await createLocator(driver, "t", "role=text[name='Ready']").count()).toBe(1);
      expect(calls).toEqual({ query: 1, snapshot: 1 });
    });

    it("treats an empty native answer as no match, not as a fallback", async () => {
      const { driver, calls } = pushdownDriver(() => []);
      expect(await createLocator(driver, "t", "role=button[name='Missing']").count()).toBe(0);
      expect(calls.snapshot).toBe(0);
    });
  });

  describe("waitFor({ state, hasText, timeoutMs }) (PH1-T27)", () => {
    it("waits for visible, hidden, attached, detached, and hasText via snapshot polling", async () => {
      let step = 0;
      const driver: DriverProvider = {
        id: "mock",
        capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => {
          step++;
          if (step === 1) {
            return { snapshotId: "s1", root: node("@r", "window", { children: [] }) };
          }
          if (step === 2) {
            return {
              snapshotId: "s2",
              root: node("@r", "window", {
                children: [
                  node("@st", "text", {
                    automationId: "status",
                    name: "Pending",
                    states: { enabled: true, visible: false, focused: false },
                  }),
                ],
              }),
            };
          }
          if (step === 3) {
            return {
              snapshotId: "s3",
              root: node("@r", "window", {
                children: [
                  node("@st", "text", {
                    automationId: "status",
                    name: "Recorded #1: INV-42",
                    states: { enabled: true, visible: true, focused: false },
                  }),
                ],
              }),
            };
          }
          if (step === 4) {
            return {
              snapshotId: "s4",
              root: node("@r", "window", {
                children: [
                  node("@st", "text", {
                    automationId: "status",
                    name: "Recorded #1: INV-42",
                    states: { enabled: true, visible: false, focused: false },
                  }),
                ],
              }),
            };
          }
          return { snapshotId: `s${step}`, root: node("@r", "window", { children: [] }) };
        },
        perform: async (): Promise<ActionResult> => ({ ok: true }),
      };

      const status = createLocator(driver, "t1", "id=status", { timeoutMs: 1_000, pollIntervalMs: 5 });
      await status.waitFor({ state: "attached" }); // step 1 -> empty, step 2 -> attached (hidden)
      expect(step).toBe(2);
      await status.waitFor({ state: "visible", hasText: /INV-\d+/ }); // step 3 -> visible + matches regex
      expect(step).toBe(3);
      await status.waitFor({ state: "hidden" }); // step 4 -> hidden
      expect(step).toBe(4);
      await status.waitFor({ state: "detached" }); // step 5 -> detached
      expect(step).toBe(5);
    });

    it("throws a clear LocatorTimeoutError when state or hasText is not reached", async () => {
      const driver: DriverProvider = {
        id: "mock",
        capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => ({
          snapshotId: "s1",
          root: node("@r", "window", {
            children: [node("@st", "text", { automationId: "status", name: "Still loading" })],
          }),
        }),
        perform: async (): Promise<ActionResult> => ({ ok: true }),
      };

      const status = createLocator(driver, "t1", "id=status", { timeoutMs: 40, pollIntervalMs: 10 });
      await expect(status.waitFor({ hasText: "Submitted" })).rejects.toThrow(LocatorTimeoutError);
      await expect(status.waitFor({ hasText: "Submitted" })).rejects.toThrow(
        /waiting for state "visible" matching "Submitted"/,
      );
      await expect(status.waitFor({ state: "detached" })).rejects.toThrow(
        /waiting for state "detached".*still attached/,
      );
    });

    it("pushes waitFor down to the driver when nativeQueryPushdown is true, and falls back when it returns false", async () => {
      const calls = { waitFor: 0, snapshot: 0 };
      const driver: DriverProvider = {
        id: "pushdown-mock",
        capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: true, screenshots: false },
        canHandle: () => 100,
        listTargets: async () => [],
        snapshot: async () => {
          calls.snapshot++;
          return {
            snapshotId: "s1",
            root: node("@r", "window", { children: [node("@st", "text", { name: "Done" })] }),
          };
        },
        waitFor: async (_t, parsed) => {
          calls.waitFor++;
          return parsed.raw !== "role=text[name='Done']";
        },
        perform: async (): Promise<ActionResult> => ({ ok: true }),
      };

      await createLocator(driver, "t1", "id=status").waitFor({ hasText: "OK" });
      expect(calls).toEqual({ waitFor: 1, snapshot: 0 });

      await createLocator(driver, "t1", "role=text[name='Done']").waitFor({ hasText: "Done" });
      expect(calls).toEqual({ waitFor: 2, snapshot: 1 });
    });
  });
});

describe("heal hook (PH1-T03)", () => {
  const states = { enabled: true, visible: true, focused: false };
  function app(children: UiNode[]) {
    const clicked: string[] = [];
    const driver: DriverProvider = {
      id: "fake",
      capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
      canHandle: () => 0,
      listTargets: async () => [],
      snapshot: async () => ({
        snapshotId: "s",
        root: { ref: "@root", role: "window", name: "App", states, hasChildren: true, children },
      }),
      perform: async (_t: string, ref: string, action: ActionRequest): Promise<ActionResult> => {
        clicked.push(`${action.kind}:${ref}`);
        return { ok: true };
      },
    };
    return { driver, clicked };
  }
  const save: UiNode = { ref: "@save", role: "button", name: "Save", states, hasChildren: false };

  it("is asked only after the selector has matched nothing, and its node is acted on", async () => {
    const { driver, clicked } = app([save]);
    let asked = 0;
    const heal = {
      afterMs: 20,
      find: (root: UiNode) => {
        asked++;
        return root.children?.[0];
      },
    };
    await createLocator(driver, "t", "role=button[name='Save']", { heal }).click({ timeoutMs: 500 });
    expect(asked).toBe(0); // the selector matched: no heal

    const started = Date.now();
    await createLocator(driver, "t", "role=button[name='Store']", { heal }).click({ timeoutMs: 500 });
    expect(asked).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(20);
    expect(clicked).toEqual(["click:@save", "click:@save"]);
  });

  it("times out as usual when the hook finds nothing, and derived locators never inherit it", async () => {
    const { driver } = app([save]);
    let asked = 0;
    const heal = { afterMs: 0, find: () => (asked++, undefined) };
    await expect(createLocator(driver, "t", "id=gone", { heal }).click({ timeoutMs: 120 })).rejects.toBeInstanceOf(
      LocatorTimeoutError,
    );
    expect(asked).toBeGreaterThan(0);
    const seen = asked;
    const child = createLocator(driver, "t", "role=window", { heal }).locator("id=gone");
    await expect(child.click({ timeoutMs: 120 })).rejects.toBeInstanceOf(LocatorTimeoutError);
    expect(asked).toBe(seen);
  });
});
