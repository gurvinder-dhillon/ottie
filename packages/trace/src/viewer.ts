// SPDX-License-Identifier: Apache-2.0
// Trace viewer v1 (PH1-T10): one self-contained `index.html` per trace bundle, so a run can be inspected by opening a
// file: no server, no install, attachable to an issue. Steps, screenshots, tree diffs, trees, heals, actions with code
// locations, and network side by side. Ideas from Playwright's trace viewer (study only, Apache-2.0); no code copied.
//
// Security: trees and events carry text from other people's applications. The page renders every value with
// `textContent` and builds the DOM with `createElement`; it never parses data as HTML. The embedded JSON has `<`
// escaped, so data cannot close the script element. The bundle's text is already masked (Threat Model T1).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readTraceBundle } from "./bundle.js";

/** Everything the page needs, embedded as JSON: the bundle plus the trees and diffs its steps refer to. */
function viewerData(dir: string): unknown {
  const bundle = readTraceBundle(dir);
  const files: Record<string, unknown> = {};
  for (const attempt of bundle.manifest.attempts) {
    for (const step of attempt.steps) {
      for (const capture of step.captures) {
        for (const rel of [capture.tree, capture.diff]) {
          if (rel && existsSync(join(dir, rel))) files[rel] = JSON.parse(readFileSync(join(dir, rel), "utf8"));
        }
      }
    }
  }
  return { manifest: bundle.manifest, events: bundle.events, network: bundle.network, heals: bundle.heals, files };
}

/** JSON that is safe inside `<script type="application/json">`: no `<`, so no `</script>` and no comments. */
function embed(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Writes `index.html` into the bundle and returns its path. */
export function writeTraceViewer(dir: string): string {
  const path = join(dir, "index.html");
  writeFileSync(path, renderTraceViewer(viewerData(dir)));
  return path;
}

/** The page's only script. Its hash is the only script the Content-Security-Policy allows (see below). */
const VIEWER_SCRIPT = `
"use strict";
const data = JSON.parse(document.getElementById("trace-data").textContent);
const m = data.manifest;
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k === "class") node.className = v; else if (k === "text") node.textContent = String(v); else node.setAttribute(k, String(v));
  }
  for (const child of children) if (child !== undefined && child !== null) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
function kv(label, value) { return value === undefined || value === null || value === "" ? null : el("span", { class: "kv" }, label + " ", el("b", { text: value })); }
function badge(text) { return el("span", { class: "badge " + text, text }); }

// Header: who and what the run was.
const id = m.identity || {};
const s = m.summary || {};
const last = m.attempts[m.attempts.length - 1] || {};
document.getElementById("summary").append(...[
  el("h1", { text: (id.flow && id.flow.id) || m.run_id }),
  kv("run", m.run_id), kv("status", last.status || s.status), kv("project", id.project), kv("environment", id.environment),
  kv("version", id.flow && id.flow.version), kv("trigger", id.trigger && (id.trigger.kind + (id.trigger.id ? " " + id.trigger.id : ""))),
  kv("attempts", m.attempts.length), kv("model calls", s.model_calls), kv("cost", s.cost_usd !== undefined ? "$" + s.cost_usd : undefined),
].filter(Boolean)); // append() would print a missing field as the text "null"

// Heals by step, from the events (accepted, rejected and skipped) and heals.json (the new fingerprints).
const healEvents = data.events.filter((e) => e.type === "action.healed" || e.type.startsWith("heal."));

const nav = document.getElementById("steps");
const buttons = [];
m.attempts.forEach((attempt) => {
  nav.append(el("h2", { text: "Attempt " + attempt.attempt + (attempt.status ? " · " + attempt.status : "") }));
  if (attempt.steps.length === 0) nav.append(el("div", { class: "note", style: "padding:6px 12px", text: "no step ran (all replayed)" }));
  attempt.steps.forEach((step) => {
    const heals = healEvents.filter((e) => e.step === step.name && e.type !== "action.healed");
    const b = el("button", { type: "button", "data-step": step.name, "data-attempt": attempt.attempt },
      step.name, badge(step.status), ...heals.map((h) => badge(h.type.replace("heal.", "heal "))));
    b.addEventListener("click", () => show(attempt, step, b));
    buttons.push(b);
    nav.append(b);
  });
});
if (data.network.length > 0) {
  const b = el("button", { type: "button", "data-view": "network" }, "Network", el("span", { class: "badge", text: String(data.network.length) }));
  b.addEventListener("click", () => showNetwork(b));
  nav.append(el("h2", { text: "Run" }), b);
}

function select(button) {
  for (const other of nav.querySelectorAll("button")) other.removeAttribute("aria-current");
  button.setAttribute("aria-current", "true");
}

function treeNode(node) {
  const label = node.role + (node.automationId ? "#" + node.automationId : "") + (node.name ? " " + JSON.stringify(node.name) : "") + (node.value !== undefined ? " = " + JSON.stringify(node.value) : "");
  if (!node.children || node.children.length === 0) return el("li", { text: label });
  const details = el("details", { open: "" }, el("summary", { text: label }), el("ul", {}, ...node.children.map(treeNode)));
  return el("li", {}, details);
}

function show(attempt, step, button) {
  select(button);
  const detail = document.getElementById("detail");
  detail.replaceChildren();
  detail.append(
    el("h2", {}, step.name, badge(step.status)),
    el("div", { class: "kv" }, "attempt " + attempt.attempt + " · " + step.duration_ms + " ms" + (step.location ? " · " : ""), step.location ? el("code", { text: step.location }) : null),
  );
  if (step.error) detail.append(el("p", { class: "failed", text: step.error }));

  const heals = healEvents.filter((e) => e.step === step.name);
  if (heals.length > 0) {
    detail.append(el("h3", { text: "Heals" }));
    detail.append(el("table", {}, el("tr", {}, el("th", { text: "event" }), el("th", { text: "target" }), el("th", { text: "strategy" }), el("th", { text: "score" }), el("th", { text: "note" })),
      ...heals.map((h) => el("tr", { class: "heal" }, el("td", {}, badge(h.type === "action.healed" ? "healed" : h.type.replace("heal.", ""))), el("td", { text: h.lock_key || h.selector || "" }), el("td", { text: h.heal_strategy || "" }), el("td", { text: h.heal_score !== undefined ? h.heal_score : "" }), el("td", { text: h.error || "" })))));
  }

  const actions = data.events.filter((e) => e.step === step.name && (e.type === "action.completed" || e.type === "action.failed"));
  if (actions.length > 0) {
    detail.append(el("h3", { text: "Actions" }));
    detail.append(el("table", {}, el("tr", {}, el("th", { text: "action" }), el("th", { text: "selector" }), el("th", { text: "ms" }), el("th", { text: "code" }), el("th", { text: "error" })),
      ...actions.map((a) => el("tr", { class: a.type === "action.failed" ? "failed" : "" }, el("td", { text: a.action }), el("td", {}, el("code", { text: a.selector || "" })), el("td", { text: a.duration_ms !== undefined ? a.duration_ms : "" }), el("td", {}, el("code", { text: a.location || "" })), el("td", { text: a.error || "" })))));
  }

  detail.append(el("h3", { text: "Screens after the step" }));
  if (step.captures.length === 0) detail.append(el("p", { class: "note", text: "No target was open." }));
  for (const c of step.captures) {
    const left = el("div", {}, el("div", { class: "kv" }, "target ", el("b", { text: c.target_id })));
    if (c.screenshot) left.append(el("img", { src: c.screenshot, alt: "Screenshot of " + c.target_id + " after " + step.name }));
    else left.append(el("p", { class: "note", text: "No screenshot: " + (c.screenshot_skipped || "not taken") }));
    const right = el("div", {});
    const diff = c.diff && data.files[c.diff];
    if (diff) {
      right.append(el("div", { class: "kv", text: "+" + diff.added.length + " added, −" + diff.removed.length + " removed, ~" + diff.changed.length + " changed" }));
      right.append(el("ul", { class: "diff" },
        ...diff.added.map((p) => el("li", { class: "add", text: "+ " + p })),
        ...diff.removed.map((p) => el("li", { class: "del", text: "− " + p })),
        ...diff.changed.map((x) => el("li", { class: "chg", text: "~ " + x.path + ": " + JSON.stringify(x.before) + " → " + JSON.stringify(x.after) }))));
    } else if (c.snapshot_error) right.append(el("p", { class: "note", text: "No tree: " + c.snapshot_error }));
    const tree = c.tree && data.files[c.tree];
    if (tree) right.append(el("details", { class: "tree" }, el("summary", { text: "Full tree" }), el("ul", {}, treeNode(tree))));
    detail.append(el("div", { class: "capture" }, left, right));
  }
}

function showNetwork(button) {
  select(button);
  const detail = document.getElementById("detail");
  detail.replaceChildren(el("h2", { text: "Network" }), el("p", { class: "note", text: "Method, address and status only: headers, bodies and query values are never recorded." }),
    el("table", {}, el("tr", {}, el("th", { text: "method" }), el("th", { text: "url" }), el("th", { text: "status" }), el("th", { text: "ms" }), el("th", { text: "type" })),
      ...data.network.map((n) => el("tr", {}, el("td", { text: n.method }), el("td", {}, el("code", { text: n.url })), el("td", { text: n.status !== undefined ? n.status : (n.failure || "") }), el("td", { text: n.duration_ms !== undefined ? n.duration_ms : "" }), el("td", { text: n.resource_type || "" })))));
}

// Open the first failed step, else the last step that ran.
const all = buttons;
const firstFailed = all.find((b) => b.querySelector(".badge.failed"));
(firstFailed || all[all.length - 1])?.click();
if (all.length === 0) document.getElementById("detail").append(el("p", { class: "note", text: "No step ran in this run." }));
`;

/**
 * Content-Security-Policy: no network, images from the bundle only, and no script but `VIEWER_SCRIPT`, by hash. So
 * even if a rendering bug ever turned data into markup, an injected `onerror` or `<script>` would not run.
 */
const CSP = `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'sha256-${createHash(
  "sha256",
)
  .update(VIEWER_SCRIPT)
  .digest("base64")}'`;

/** The viewer page for already-collected data. */
export function renderTraceViewer(data: unknown): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="${CSP}" />
<title>Taskwright trace</title>
<style>
:root { --bg:#fff; --fg:#1b1f24; --muted:#59636e; --line:#d1d9e0; --panel:#f6f8fa; --ok:#1a7f37; --bad:#cf222e; --warn:#9a6700; --sel:#ddf4ff; --add:#dafbe1; --del:#ffebe9; --chg:#fff8c5; }
@media (prefers-color-scheme: dark) { :root { --bg:#0d1117; --fg:#e6edf3; --muted:#9198a1; --line:#3d444d; --panel:#151b23; --ok:#3fb950; --bad:#f85149; --warn:#d29922; --sel:#1f3a5f; --add:#12261e; --del:#2d1416; --chg:#2e2a12; } }
* { box-sizing: border-box; }
body { margin:0; font:14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
header { padding:12px 16px; border-bottom:1px solid var(--line); display:flex; flex-wrap:wrap; gap:8px 20px; align-items:baseline; }
header h1 { font-size:16px; margin:0; }
.kv { color:var(--muted); } .kv b { color:var(--fg); font-weight:600; }
main { display:grid; grid-template-columns:minmax(220px, 300px) 1fr; min-height:calc(100vh - 50px); }
nav { border-right:1px solid var(--line); background:var(--panel); overflow:auto; }
nav h2 { font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin:12px 12px 4px; }
nav button { all:unset; display:block; width:100%; padding:6px 12px; cursor:pointer; box-sizing:border-box; }
nav button:hover, nav button:focus-visible { background:var(--sel); outline:none; }
nav button[aria-current="true"] { background:var(--sel); font-weight:600; }
.badge { display:inline-block; font-size:11px; padding:0 6px; border-radius:10px; border:1px solid currentColor; margin-left:6px; }
.completed { color:var(--ok); } .failed, .rejected { color:var(--bad); } .paused, .skipped { color:var(--warn); } .accepted { color:var(--ok); }
section#detail { padding:16px; overflow:auto; }
section h2 { font-size:15px; margin:0 0 4px; } section h3 { font-size:13px; margin:16px 0 6px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
.capture { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:16px; border:1px solid var(--line); border-radius:8px; padding:12px; margin:8px 0; }
.capture img { max-width:100%; border:1px solid var(--line); border-radius:4px; }
.note { color:var(--muted); font-style:italic; }
ul.diff { list-style:none; margin:0; padding:0; font:12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
ul.diff li { padding:1px 6px; border-radius:3px; margin:1px 0; overflow-wrap:anywhere; }
li.add { background:var(--add); } li.del { background:var(--del); } li.chg { background:var(--chg); }
details.tree { font:12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; } details.tree ul { margin:0; padding-left:16px; }
table { border-collapse:collapse; width:100%; font-size:13px; } td, th { border-bottom:1px solid var(--line); padding:4px 6px; text-align:left; vertical-align:top; overflow-wrap:anywhere; }
code { font:12px ui-monospace, SFMono-Regular, Menlo, monospace; }
@media (max-width: 760px) { main { grid-template-columns:1fr; } nav { border-right:0; border-bottom:1px solid var(--line); max-height:40vh; } .capture { grid-template-columns:1fr; } }
</style>
</head>
<body>
<header id="summary"></header>
<main>
<nav id="steps" aria-label="Steps"></nav>
<section id="detail" aria-live="polite"></section>
</main>
<script type="application/json" id="trace-data">${embed(data)}</script>
<script>${VIEWER_SCRIPT}</script>
</body>
</html>
`;
}
