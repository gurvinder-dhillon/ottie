#!/usr/bin/env node
// Checks the HTML docs portal in docs/ for broken structure and references.
// Zero dependencies. Run: node scripts/check-docs.mjs   (exit code 1 on any failure)
//
// Checks:
//  1. Every portal page has a <title>, <main class="content">, the shared app.js,
//     a data-page equal to its own path and a data-root that points back to docs/.
//  2. Every relative href/src resolves to an existing file.
//  3. The sidebar nav (NAV_SECTIONS in assets/app.js) lists only existing pages,
//     and every portal page is listed in it.
//  4. sdlc/manifest.json is valid JSON, its paths exist, every ADR file is
//     registered, and IDs are unique.
//  5. Every CAP-xx and ADR-xxx mentioned anywhere is defined in the manifest.
//  6. The roadmap contains no time or effort estimates (project rule).
//  7. No literal Markdown (**bold**) leaked into HTML prose.

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";

const DOCS = process.env.DOCS_DIR
  ? resolve(process.env.DOCS_DIR)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "docs");
// Standalone pages that intentionally do not use the portal shell.
const STANDALONE = new Set(["research/code-first-rpa-blueprint.html"]);

const errors = [];
const fail = (file, msg) => errors.push(`${file}: ${msg}`);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const toRel = (abs) => relative(DOCS, abs).split("\\").join("/");
const htmlFiles = walk(DOCS)
  .filter((f) => f.endsWith(".html"))
  .map(toRel)
  .sort();
const portalPages = htmlFiles.filter((f) => !STANDALONE.has(f));

// 1 + 2: page structure and local references
for (const page of htmlFiles) {
  const src = readFileSync(join(DOCS, page), "utf8");
  if (!/<title>[^<]+<\/title>/.test(src)) fail(page, "missing <title>");

  if (!STANDALONE.has(page)) {
    if (!/<main class="content">/.test(src)) fail(page, 'missing <main class="content">');
    const dataPage = src.match(/data-page="([^"]*)"/)?.[1];
    if (dataPage !== page) fail(page, `data-page is "${dataPage}", expected "${page}"`);
    const depth = page.split("/").length - 1;
    const expectedRoot = depth === 0 ? "." : Array(depth).fill("..").join("/");
    const dataRoot = src.match(/data-root="([^"]*)"/)?.[1];
    if (dataRoot !== expectedRoot) fail(page, `data-root is "${dataRoot}", expected "${expectedRoot}"`);
    if (!src.includes(`src="${depth === 0 ? "" : expectedRoot + "/"}assets/app.js"`)) {
      fail(page, "does not load the shared assets/app.js");
    }
  }

  // Markdown that leaked into HTML (e.g. **bold** from a generator) renders literally.
  const prose = src
    .replace(/<pre[\s\S]*?<\/pre>/g, "")
    .replace(/<code[\s\S]*?<\/code>/g, "")
    .replace(/<script[\s\S]*?<\/script>/g, "");
  const leaked = prose.match(/\*\*[^*\n<>]+\*\*/);
  if (!STANDALONE.has(page) && leaked) fail(page, `literal Markdown in HTML: "${leaked[0]}"`);

  // Strip <pre> and <code> blocks so example code is not treated as links.
  const linkable = src.replace(/<pre[\s\S]*?<\/pre>/g, "").replace(/<code[\s\S]*?<\/code>/g, "");
  for (const m of linkable.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    const ref = m[1];
    if (/^(https?:|mailto:|#|data:|javascript:)/.test(ref)) continue;
    const target = posix.normalize(posix.join(posix.dirname(page), ref.split("#")[0].split("?")[0]));
    if (!existsSync(join(DOCS, target))) fail(page, `broken link "${ref}"`);
  }
}

// 3: navigation
const appJs = readFileSync(join(DOCS, "assets/app.js"), "utf8");
const navPaths = [...appJs.matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1]);
for (const p of navPaths) if (!htmlFiles.includes(p)) fail("assets/app.js", `nav entry "${p}" does not exist`);
for (const p of portalPages) if (!navPaths.includes(p)) fail(p, "page is not listed in the sidebar nav");
const dupNav = navPaths.filter((p, i) => navPaths.indexOf(p) !== i);
if (dupNav.length) fail("assets/app.js", `duplicate nav entries: ${dupNav.join(", ")}`);

// 4: manifest
let manifest = {};
try {
  manifest = JSON.parse(readFileSync(join(DOCS, "sdlc/manifest.json"), "utf8"));
} catch (e) {
  fail("sdlc/manifest.json", `invalid JSON: ${e.message}`);
}
for (const [tier, paths] of Object.entries(manifest.tiers ?? {})) {
  for (const p of paths)
    if (!htmlFiles.includes(p)) fail("sdlc/manifest.json", `tier "${tier}" lists missing page "${p}"`);
}
const capIds = (manifest.capabilities ?? []).map((c) => c.id);
const adrIds = (manifest.adrs ?? []).map((a) => a.id);
for (const [kind, ids] of [
  ["capability", capIds],
  ["ADR", adrIds],
]) {
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) fail("sdlc/manifest.json", `duplicate ${kind} ids: ${dup.join(", ")}`);
}
for (const a of manifest.adrs ?? []) {
  if (!htmlFiles.includes(a.path)) fail("sdlc/manifest.json", `${a.id} path "${a.path}" does not exist`);
}
for (const f of htmlFiles.filter((f) => f.startsWith("architecture/adr/"))) {
  if (!(manifest.adrs ?? []).some((a) => a.path === f)) fail("sdlc/manifest.json", `ADR file "${f}" is not registered`);
}

// 5: every referenced ID is defined
for (const page of htmlFiles.filter((f) => !STANDALONE.has(f))) {
  const src = readFileSync(join(DOCS, page), "utf8");
  for (const m of new Set(src.match(/\bCAP-\d{2}\b/g) ?? [])) {
    if (!capIds.includes(m)) fail(page, `references undefined capability ${m}`);
  }
  for (const m of new Set(src.match(/\bADR-\d{3}\b/g) ?? [])) {
    if (!adrIds.includes(m)) fail(page, `references undefined ${m}`);
  }
}

// 6: no time or effort estimates in the roadmap
const roadmap = readFileSync(join(DOCS, "sdlc/roadmap.html"), "utf8").replace(/<[^>]+>/g, " ");
const estimate = roadmap.match(/\b\d+\s*(?:-|to|–)?\s*\d*\s*(?:days?|weeks?|months?|sprints?|story points?)\b/i);
if (estimate) fail("sdlc/roadmap.html", `contains a time/effort estimate: "${estimate[0].trim()}"`);

if (errors.length) {
  console.error(`docs check FAILED (${errors.length} problem${errors.length === 1 ? "" : "s"}):`);
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}
console.log(
  `docs check passed: ${htmlFiles.length} pages, ${navPaths.length} nav entries, ` +
    `${capIds.length} capabilities, ${adrIds.length} ADRs`,
);
