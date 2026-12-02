import { performance } from "node:perf_hooks";
import { matchSelector, parseSelector } from "../dist/index.js";

function makeNode(ref, role, extra = {}) {
  const children = extra.children;
  return {
    ref,
    role,
    states: { enabled: true, visible: true, focused: false },
    hasChildren: Boolean(children && children.length > 0),
    ...extra,
  };
}

function build2000NodeTree() {
  const toolbarButtons = [];
  for (let i = 0; i < 10; i++) {
    toolbarButtons.push(makeNode(`@b:tb-${i}`, "button", { name: `Tool ${i}` }));
  }

  const rows = [];
  for (let r = 0; r < 248; r++) {
    const cells = [];
    for (let c = 0; c < 6; c++) {
      cells.push(
        makeNode(`@b:r${r}-c${c}`, "cell", {
          name: `Cell ${r}-${c}`,
          value: `val-${r}-${c}`,
        }),
      );
    }
    cells.push(
      makeNode(`@b:r${r}-btn`, "button", {
        name: r === 240 ? "Post Invoice" : `Edit ${r}`,
      }),
    );
    rows.push(
      makeNode(`@b:row-${r}`, "row", {
        name: `Row ${r}`,
        children: cells,
      }),
    );
  }

  const dialog = makeNode("@b:dialog", "dialog", {
    name: "Confirm Payment",
    children: [
      makeNode("@b:dlg-text", "text", { name: "Proceed with payment?" }),
      makeNode("@b:dlg-cancel", "button", { name: "Cancel" }),
      makeNode("@b:dlg-ok", "button", { name: "Confirm" }),
    ],
  });

  const root = makeNode("@b:root", "window", {
    name: "ERP Workspace",
    children: [
      makeNode("@b:toolbar", "toolbar", { children: toolbarButtons }),
      makeNode("@b:table", "table", { name: "Invoices", children: rows }),
      dialog,
    ],
  });

  let totalNodes = 0;
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    totalNodes++;
    if (cur.children) {
      for (const ch of cur.children) stack.push(ch);
    }
  }

  return { root, totalNodes };
}

function runBench(root, label, rawSelector, iterations = 200) {
  const parsed = parseSelector(rawSelector);
  for (let i = 0; i < 30; i++) {
    matchSelector(root, parsed);
  }

  const samples = [];
  let matches = 0;
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const res = matchSelector(root, parsed);
    samples.push(performance.now() - t0);
    matches = res.length;
  }

  samples.sort((a, b) => a - b);
  const p50 = samples[Math.floor(samples.length * 0.5)];
  const p95 = samples[Math.floor(samples.length * 0.95)];
  const min = samples[0];
  const max = samples[samples.length - 1];

  return {
    label,
    selector: rawSelector,
    matches,
    iterations,
    minMs: Number(min.toFixed(4)),
    p50Ms: Number(p50.toFixed(4)),
    p95Ms: Number(p95.toFixed(4)),
    maxMs: Number(max.toFixed(4)),
  };
}

const { root, totalNodes } = build2000NodeTree();
const cases = [
  runBench(root, "single-role-name", "role=button[name='Post Invoice']"),
  runBench(
    root,
    "chained-table-row-button",
    "role=table[name='Invoices'] >> role=row >> role=button[name='Post Invoice']",
  ),
  runBench(root, "chained-nth-cell-text", "role=table[name='Invoices'] >> role=row[nth=240] >> text='val-240-5'"),
  runBench(root, "chained-dialog-confirm", "role=dialog[name='Confirm Payment'] >> role=button[name='Confirm']"),
];

const report = {
  nodes: totalNodes,
  targetMedianMs: 2.0,
  nodeVersion: process.version,
  platform: process.platform,
  arch: process.arch,
  cases,
};

console.log(JSON.stringify(report, null, 2));

const failed = cases.filter((c) => c.p50Ms >= report.targetMedianMs);
if (failed.length > 0) {
  console.error(`Benchmark FAILED: ${failed.length} case(s) exceeded ${report.targetMedianMs}ms median`);
  process.exit(1);
}
