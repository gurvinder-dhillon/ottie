// SPDX-License-Identifier: Apache-2.0
// llms.txt (https://llmstxt.org) for the user docs: an index, every page in one file, and each page's Markdown, so a
// coding agent can read the docs without a browser (PH1-T46). The page list is the user sidebar in config.mts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SUMMARY =
  "Ottie is open-source, code-first automation for web apps, desktop apps and APIs. A coding agent writes a flow as " +
  "plain TypeScript or Python; a durable runtime runs it deterministically, never repeats a completed step, and keeps " +
  "secrets out of everything it records. Ottie is pre-alpha.";

/** The user sidebar's sections and pages, read from config.mts: `[{ section, pages: [{ title, link }] }]`. */
export function userSections(srcDir) {
  const config = readFileSync(join(srcDir, ".vitepress", "config.mts"), "utf8");
  const from = config.indexOf("const docsSidebar");
  const to = config.indexOf("\nconst ", from + 1);
  const sidebar = config.slice(from, to);
  const sections = [];
  for (const match of sidebar.matchAll(/text: "([^"]+)",\s*(?:link: "([^"]+)"|items:)/g)) {
    const [, text, link] = match;
    if (link) sections.at(-1).pages.push({ title: text, link });
    else sections.push({ section: text, pages: [] });
  }
  return sections;
}

/** A link such as `/concepts/` or `/guides/web` to its source file. */
export const sourceOf = (link) => `${link.slice(1)}${link.endsWith("/") ? "index" : ""}.md`;

const withoutFrontmatter = (text) => text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

/** The contents of llms.txt and llms-full.txt, and each page's Markdown by path. */
export function llmsFiles(srcDir) {
  const index = ["# Ottie", "", `> ${SUMMARY}`, ""];
  const full = ["# Ottie documentation", "", `> ${SUMMARY}`, ""];
  const pages = new Map();
  for (const { section, pages: list } of userSections(srcDir)) {
    index.push(`## ${section}`, "");
    for (const { title, link } of list) {
      const path = sourceOf(link);
      const body = withoutFrontmatter(readFileSync(join(srcDir, path), "utf8"));
      pages.set(path, `${body}\n`);
      index.push(`- [${title}](/${path})`);
      full.push("---", "", `Source: /${path}`, "", body, "");
    }
    index.push("");
  }
  return { index: index.join("\n"), full: full.join("\n"), pages };
}

export function writeLlmsFiles(srcDir, outDir) {
  const { index, full, pages } = llmsFiles(srcDir);
  const write = (path, text) => {
    mkdirSync(dirname(join(outDir, path)), { recursive: true });
    writeFileSync(join(outDir, path), text);
  };
  write("llms.txt", index);
  write("llms-full.txt", full);
  for (const [path, text] of pages) write(path, text);
}
