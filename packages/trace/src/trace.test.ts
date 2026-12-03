import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunEvent, RunEventSummary, UiNode } from "@taskwright/protocol";
import {
  TRACE_FORMAT,
  TraceBundleWriter,
  diffTrees,
  readTraceBundle,
  safeName,
  scrubUrl,
  toTraceNode,
} from "./index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "tw-trace-"));
  dirs.push(d);
  return d;
};

const states = { enabled: true, visible: true, focused: false };
const node = (role: UiNode["role"], name: string, extra: Partial<UiNode> = {}): UiNode => ({
  ref: `@${Math.random()}`,
  role,
  name,
  states,
  hasChildren: false,
  ...extra,
});
const tree = (...children: UiNode[]): UiNode => ({ ...node("window", "Notes"), hasChildren: true, children });

describe("diffTrees (PH1-T09)", () => {
  it("reports added, removed and changed nodes by a stable path, ignoring ephemeral refs", () => {
    const before = toTraceNode(
      tree(node("textbox", "Note", { value: "" }), node("button", "Save"), node("text", "Draft")),
    );
    const after = toTraceNode(
      tree(
        node("textbox", "Note", { value: "hello" }),
        node("button", "Save", { states: { ...states, enabled: false } }),
        node("text", "Saved: hello"),
      ),
    );
    const diff = diffTrees(before, after);
    expect(diff.added).toEqual(['window["Notes"] > text["Saved: hello"]']);
    expect(diff.removed).toEqual(['window["Notes"] > text["Draft"]']);
    expect(diff.changed.map((c) => c.path)).toEqual([
      'window["Notes"] > textbox["Note"]',
      'window["Notes"] > button["Save"]',
    ]);
    expect(diff.changed[0]).toMatchObject({ before: { value: "" }, after: { value: "hello" } });
    expect(JSON.stringify(after)).not.toContain('"ref"');
  });

  it("keeps same-named siblings apart, and treats a first capture as all added", () => {
    const t = toTraceNode(tree(node("button", "Twin"), node("button", "Twin", { automationId: "b" })));
    expect(diffTrees(undefined, t).added).toEqual([
      'window["Notes"]',
      'window["Notes"] > button["Twin"]',
      'window["Notes"] > button#b["Twin"]',
    ]);
    expect(diffTrees(t, t)).toEqual({ added: [], removed: [], changed: [] });
  });
});

describe("trace bundles (PH1-T09)", () => {
  it("keeps URL origins, paths and query names, never query values", () => {
    expect(scrubUrl("https://portal.test/submit?token=abc&page=2#x")).toBe("https://portal.test/submit?token=*&page=*");
    expect(scrubUrl("data:text/html,secret")).toBe("data:…");
    expect(scrubUrl("not a url")).toBe("(unparsed url)");
    expect(safeName("run_1/pay")).toBe("run_1_pay");
  });

  it("masks every text file, adds an attempt per run start, and reads back", () => {
    const root = tmp();
    const mask = (s: string) => s.replaceAll("hunter2", "***");
    const first = new TraceBundleWriter(root, "run-1", mask);
    const rel = first.writeJson(`${first.stepDir(0, "log in")}/t.tree.json`, { value: "hunter2" });
    first.appendNetwork({ ts: "t", target_id: "t", method: "POST", url: "https://x.test/login?pw=hunter2" });
    first.addStep({
      index: 0,
      name: "log in",
      status: "failed",
      error: "bad hunter2",
      started_at: "t",
      duration_ms: 1,
      captures: [],
    });
    const summary = { run_id: "run-1", status: "failed" } as RunEventSummary;
    first.finish(
      "failed",
      [{ seq: 1, run_id: "run-1", ts: "t", type: "run.failed", error: "hunter2", model_calls: 0 } as RunEvent],
      summary,
    );
    const second = new TraceBundleWriter(root, "run-1", mask);
    second.finish("completed", [], { ...summary, status: "completed" });

    const bundle = readTraceBundle(join(root, "run-1"));
    expect(bundle.manifest.format).toBe(TRACE_FORMAT);
    expect(bundle.manifest.attempts.map((a) => [a.attempt, a.status])).toEqual([
      [1, "failed"],
      [2, "completed"],
    ]);
    expect(rel).toBe("a1/000-log_in/t.tree.json");
    for (const file of ["manifest.json", "network.jsonl", rel]) {
      expect(readFileSync(join(bundle.dir, file), "utf8")).not.toContain("hunter2");
    }
  });
});
