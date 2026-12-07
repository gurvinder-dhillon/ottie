#!/usr/bin/env node
// Checks the VitePress Markdown docs portal in docs/ for broken structure and references.
// Zero dependencies. Run: node scripts/check-docs.mjs   (exit code 1 on any failure)
//
// Checks:
//  1. Every Markdown page in docs/ has a title (frontmatter `title:` or an `# H1` heading).
//  2. Every relative Markdown link resolves to an existing file (VitePress also fails build on dead links).
//  3. The sidebar nav in docs/.vitepress/config.mts lists only existing pages, has no duplicates,
//     and covers every page in docs/.
//  4. sdlc/manifest.json is valid JSON, its paths exist, every ADR file is registered,
//     and capability/ADR IDs are unique.
//  5. Every CAP-xx and ADR-xxx mentioned anywhere is defined in the manifest.
//  6. The roadmap contains no time or effort estimates (project rule).
//  7. Relative links in the repository's other Markdown files (README, AGENTS, CONTRIBUTING, package and example
//     READMEs) resolve to existing files, so docs outside docs/ cannot rot silently.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";

const DOCS = process.env.DOCS_DIR
  ? resolve(process.env.DOCS_DIR)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "docs");

const errors = [];
const fail = (file, msg) => errors.push(`${file}: ${msg}`);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (name === ".vitepress" || name === "node_modules") return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const toRel = (abs) => relative(DOCS, abs).split("\\").join("/");
const mdFiles = walk(DOCS)
  .filter((f) => f.endsWith(".md"))
  .map(toRel)
  .sort();

function stripCodeBlocks(src) {
  return src.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]+`/g, "");
}

function linkToMdPath(link) {
  const clean = link.replace(/^\/+/, "").split("#")[0].split("?")[0];
  if (clean === "") return "index.md";
  if (clean.endsWith("/")) return `${clean}index.md`;
  if (clean.endsWith(".md")) return clean;
  return `${clean}.md`;
}

// 1 + 2: page titles and local Markdown links
for (const page of mdFiles) {
  const src = readFileSync(join(DOCS, page), "utf8");
  const hasFrontmatterTitle = /^---\r?\n[\s\S]*?\btitle:\s*\S+[\s\S]*?\r?\n---/.test(src);
  const hasH1 = /^#\s+\S+/m.test(src);
  if (!hasFrontmatterTitle && !hasH1) fail(page, "missing title (frontmatter title: or # H1)");

  const linkable = stripCodeBlocks(src);
  for (const m of linkable.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const ref = m[1].trim();
    if (/^(https?:|mailto:|#|data:|javascript:)/.test(ref)) continue;
    const rawTarget = ref.split("#")[0].split("?")[0];
    if (!rawTarget) continue;

    let resolved;
    if (rawTarget.startsWith("/")) {
      resolved = linkToMdPath(rawTarget);
    } else {
      const normalized = posix.normalize(posix.join(posix.dirname(page), rawTarget));
      resolved = normalized.endsWith("/") ? `${normalized}index.md` : normalized;
    }

    if (!existsSync(join(DOCS, resolved)) && !existsSync(join(DOCS, `${resolved}.md`))) {
      fail(page, `broken link "${ref}"`);
    }
  }
}

// 3: sidebar navigation in docs/.vitepress/config.mts
const configPath = join(DOCS, ".vitepress", "config.mts");
let navPaths = [];
if (!existsSync(configPath)) {
  fail(".vitepress/config.mts", "VitePress config file is missing");
} else {
  const configSrc = readFileSync(configPath, "utf8");
  // Every sidebar list (one array, or `const …Sidebar = [...]` lists keyed by path): all `link:` entries except the
  // top bar (`nav:`), whose links repeat sidebar pages, and the social links.
  const sidebarSrc = configSrc.replace(/\n\s*nav:\s*\[[\s\S]*?\n\s*\],/, "\n").replace(/socialLinks:\s*\[[^\]]*\]/, "");
  navPaths = [...sidebarSrc.matchAll(/link:\s*"([^"]+)"/g)].map((m) => linkToMdPath(m[1]));

  for (const p of navPaths) {
    if (!mdFiles.includes(p)) fail(".vitepress/config.mts", `sidebar entry "${p}" does not exist`);
  }
  for (const p of mdFiles) {
    if (p === "index.md") continue; // the home page is reached from the site title, not a sidebar
    if (!navPaths.includes(p)) fail(p, "page is not listed in the VitePress sidebar");
  }
  const dupNav = navPaths.filter((p, i) => navPaths.indexOf(p) !== i);
  if (dupNav.length) fail(".vitepress/config.mts", `duplicate sidebar entries: ${dupNav.join(", ")}`);
}

// 4: manifest
let manifest = {};
try {
  manifest = JSON.parse(readFileSync(join(DOCS, "sdlc/manifest.json"), "utf8"));
} catch (e) {
  fail("sdlc/manifest.json", `invalid JSON: ${e.message}`);
}
for (const [tier, paths] of Object.entries(manifest.tiers ?? {})) {
  for (const p of paths) {
    if (!mdFiles.includes(p)) fail("sdlc/manifest.json", `tier "${tier}" lists missing page "${p}"`);
  }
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
  if (!mdFiles.includes(a.path)) fail("sdlc/manifest.json", `${a.id} path "${a.path}" does not exist`);
}
for (const f of mdFiles.filter((f) => f.startsWith("architecture/adr/"))) {
  if (!(manifest.adrs ?? []).some((a) => a.path === f)) {
    fail("sdlc/manifest.json", `ADR file "${f}" is not registered`);
  }
}

// 5: every referenced CAP-xx and ADR-xxx ID is defined
for (const page of mdFiles.filter((f) => f !== "research/code-first-rpa-blueprint.md")) {
  const src = readFileSync(join(DOCS, page), "utf8");
  for (const m of new Set(src.match(/\bCAP-\d{2}\b/g) ?? [])) {
    if (!capIds.includes(m)) fail(page, `references undefined capability ${m}`);
  }
  for (const m of new Set(src.match(/\bADR-\d{3}\b/g) ?? [])) {
    if (!adrIds.includes(m)) fail(page, `references undefined ${m}`);
  }
}

// 6: no time or effort estimates in the roadmap
const roadmapPath = join(DOCS, "sdlc/roadmap.md");
if (!existsSync(roadmapPath)) {
  fail("sdlc/roadmap.md", "roadmap file is missing");
} else {
  const roadmap = readFileSync(roadmapPath, "utf8");
  const estimate = roadmap.match(/\b\d+\s*(?:-|to|–)?\s*\d*\s*(?:days?|weeks?|months?|sprints?|story points?)\b/i);
  if (estimate) fail("sdlc/roadmap.md", `contains a time/effort estimate: "${estimate[0].trim()}"`);
}

// 7: links in Markdown files outside docs/ (tracked by git; skipped when not in a git checkout)
const REPO = resolve(DOCS, "..");
let repoMd = [];
try {
  repoMd = execFileSync("git", ["ls-files", "*.md"], { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !f.startsWith("docs/"));
} catch {
  repoMd = [];
}
for (const file of repoMd) {
  const src = stripCodeBlocks(readFileSync(join(REPO, file), "utf8"));
  for (const m of src.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const ref = m[1].trim();
    if (/^(https?:|mailto:|#|data:)/.test(ref)) continue;
    const target = ref.split("#")[0].split("?")[0];
    if (!target || target.includes("__name__")) continue;
    if (!existsSync(join(REPO, dirname(file), target))) fail(file, `broken link "${ref}"`);
  }
}

if (errors.length) {
  console.error(`docs check FAILED (${errors.length} problem${errors.length === 1 ? "" : "s"}):`);
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}
console.log(
  `docs check passed: ${mdFiles.length} pages, ${navPaths.length} nav entries, ` +
    `${capIds.length} capabilities, ${adrIds.length} ADRs, ${repoMd.length} other Markdown files`,
);
