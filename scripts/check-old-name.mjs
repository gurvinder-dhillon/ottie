#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Fails if the project's old name comes back (PH1-T26, ADR-008): `node scripts/check-old-name.mjs`.
// The only places it may appear are history, listed here, each with its reason.

import { execFileSync } from "node:child_process";

const OLD = ["task", "wright"].join(""); // spelled in two parts, so this file passes its own check

/** Whole files that are history. */
export const HISTORY_FILES = [
  /^docs\/architecture\/adr\/ADR-00[1-7]-/, // append-only decision records keep the names of their time
  /^docs\/architecture\/adr\/ADR-008-rename-to-ottie\.md$/, // the rename's own record
  /\/evidence\//, // recorded evidence is a record of what happened
  /^examples\/hybrid-web-desktop\/agent-eval\/prompt\.md$/, // the prompt that evidence was recorded with (its hash is checked)
  /^pnpm-lock\.yaml$/, // generated; checked by its own install
];

/** Lines that may name it anywhere, because they are about it or are internal test identifiers. */
export const HISTORY_LINES = [
  new RegExp(`${OLD}Fixture`, "i"), // the macOS fixture app (internal test identifier, ADR-008)
  new RegExp(`dev\\.${OLD}\\.fixture\\.macos`, "i"), // its bundle id
  new RegExp(`The names \`${OLD}\``, "i"), // PH1-T26's problem statement, in the roadmap and its spec
];

/** `path:line:text` matches that are not history. */
export function offending(matches) {
  return matches.filter((m) => {
    const [path, , ...rest] = m.split(":");
    const text = rest.join(":");
    return !HISTORY_FILES.some((rx) => rx.test(path ?? "")) && !HISTORY_LINES.some((rx) => rx.test(text));
  });
}

if (process.argv[1] && process.argv[1].endsWith("check-old-name.mjs")) {
  let out = "";
  try {
    out = execFileSync("git", ["grep", "-n", "-i", OLD], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    if (error.status !== 1) throw error; // 1: no match at all
  }
  const bad = offending(out.split("\n").filter(Boolean));
  if (bad.length > 0) {
    console.error(`the old name is back in ${bad.length} place(s) (PH1-T26, ADR-008):`);
    for (const line of bad.slice(0, 50)) console.error(`  ${line.slice(0, 200)}`);
    process.exitCode = 1;
  } else {
    console.log(
      `old-name check passed: ${out ? out.split("\n").filter(Boolean).length : 0} historical mentions, none elsewhere`,
    );
  }
}
