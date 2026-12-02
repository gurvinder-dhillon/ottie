import { formatCompactSnapshot } from "../dist/index.js";

function node(ref, role, extra = {}) {
  const children = extra.children;
  return {
    ref,
    role,
    states: { enabled: true, visible: true, focused: false },
    hasChildren: Boolean(children && children.length > 0),
    ...extra,
  };
}

const rows = [];
for (let i = 1; i <= 15; i++) {
  rows.push(
    node(`@w:row-${i}`, "row", {
      children: [
        node(`@w:r${i}-num`, "cell", { name: `INV-2026-${1000 + i}` }),
        node(`@w:r${i}-vendor`, "cell", { name: `Vendor ${i}` }),
        node(`@w:r${i}-amt`, "cell", { value: `$${(i * 125).toFixed(2)}` }),
        node(`@w:r${i}-btn`, "button", { name: "Approve" }),
      ],
    }),
  );
}

const webFixture = {
  snapshotId: "web-snap-001",
  root: node("@w:root", "window", {
    name: "Invoice Portal",
    bounds: { x: 0, y: 0, w: 1440, h: 900 },
    children: [
      node("@w:search", "textbox", {
        name: "Search invoices",
        automationId: "invoice-search",
        states: { enabled: true, visible: true, focused: true },
      }),
      node("@w:table", "table", {
        name: "Pending Invoices",
        children: rows,
      }),
    ],
  }),
};

const desktopFixture = {
  snapshotId: "mac-snap-001",
  root: node("@ad:win-1", "window", {
    name: "Taskwright Ledger",
    children: [
      node("@ad:tb", "toolbar", {
        name: "Main Toolbar",
        children: [
          node("@ad:tb-new", "button", { name: "New Entry" }),
          node("@ad:tb-export", "button", {
            name: "Export",
            states: { enabled: false, visible: true, focused: false },
          }),
        ],
      }),
      node("@ad:form", "dialog", {
        name: "Entry Details",
        children: [
          node("@ad:amount", "textbox", { name: "Amount", value: "250.00" }),
          node("@ad:approved", "checkbox", {
            name: "Approved",
            states: {
              enabled: true,
              visible: true,
              focused: false,
              checked: true,
            },
          }),
          node("@ad:save", "button", { name: "Save" }),
        ],
      }),
    ],
  }),
};

const webSnap = formatCompactSnapshot(webFixture, {
  targetId: "tab-1",
  surface: "web",
});
const deskSnap = formatCompactSnapshot(desktopFixture, {
  targetId: "mac-app-1",
  surface: "desktop",
});
const deskSkeleton = formatCompactSnapshot(desktopFixture, {
  targetId: "mac-app-1",
  surface: "desktop",
  skeleton: true,
  maxDepth: 1,
});

console.log("=== SIZE BUDGET REPORT ===");
console.log(
  JSON.stringify(
    {
      webFixture: webSnap.stats,
      desktopFull: deskSnap.stats,
      desktopSkeleton: deskSkeleton.stats,
    },
    null,
    2,
  ),
);
console.log("\n=== SAMPLE DESKTOP SNAPSHOT ===");
console.log(deskSnap.text);
console.log("\n=== SAMPLE DESKTOP SKELETON SNAPSHOT ===");
console.log(deskSkeleton.text);
