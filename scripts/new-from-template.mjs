#!/usr/bin/env node
// Creates a Taskwright pack or plugin from a template (ADR-006: one file to start, a package to share).
//
//   node scripts/new-from-template.mjs pack my-pack                 -> examples/my-pack
//   node scripts/new-from-template.mjs driver-plugin my-driver --out path/to/my-driver
//   node scripts/new-from-template.mjs --check                      -> fails if examples/ drifted from templates/
//
// The only placeholder is `__name__` (a lowercase package name, also used as the plugin id). Zero dependencies.

import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATES = join(ROOT, "templates");

/** The examples kept in the repository, each generated from a template and tested in CI. */
export const EXAMPLES = [
  { template: "pack", name: "greetings-pack" },
  { template: "driver-plugin", name: "notes-driver" },
];

const NAME = /^[a-z][a-z0-9-]*[a-z0-9]$/;
const SKIP = new Set(["node_modules", "dist", ".turbo", "coverage"]); // build output, like .gitignore

function files(dir) {
  return readdirSync(dir).flatMap((entry) => {
    if (SKIP.has(entry)) return [];
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

export function generate(template, name, out) {
  if (!NAME.test(name)) throw new Error(`name "${name}" must be lowercase letters, digits and '-'`);
  const source = join(TEMPLATES, template);
  if (!existsSync(source)) {
    throw new Error(`unknown template "${template}" (available: ${readdirSync(TEMPLATES).join(", ")})`);
  }
  if (existsSync(out)) throw new Error(`${relative(ROOT, out)} already exists`);
  cpSync(source, out, { recursive: true, filter: (path) => !SKIP.has(path.split(/[\\/]/).pop()) });
  for (const file of files(out)) {
    const text = readFileSync(file, "utf8");
    if (text.includes("__name__")) writeFileSync(file, text.replaceAll("__name__", name));
  }
  return out;
}

function check() {
  const work = mkdtempSync(join(tmpdir(), "tw-templates-"));
  const problems = [];
  try {
    for (const { template, name } of EXAMPLES) {
      const expected = generate(template, name, join(work, name));
      const actual = join(ROOT, "examples", name);
      const want = files(expected)
        .map((f) => relative(expected, f))
        .sort();
      const have = existsSync(actual)
        ? files(actual)
            .map((f) => relative(actual, f))
            .sort()
        : [];
      for (const f of want) {
        if (!have.includes(f)) problems.push(`examples/${name}/${f} is missing`);
        else if (readFileSync(join(expected, f), "utf8") !== readFileSync(join(actual, f), "utf8")) {
          problems.push(`examples/${name}/${f} differs from templates/${template}`);
        }
      }
      for (const f of have)
        if (!want.includes(f)) problems.push(`examples/${name}/${f} is not in templates/${template}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (problems.length) {
    console.error(`templates check FAILED:\n  - ${problems.join("\n  - ")}`);
    console.error("Regenerate with: node scripts/new-from-template.mjs <template> <name> (after removing the example)");
    process.exit(1);
  }
  console.log(`templates check passed: ${EXAMPLES.map((e) => `${e.name} (${e.template})`).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--check") {
    check();
  } else if (args.length >= 2) {
    const outFlag = args.indexOf("--out");
    const out = outFlag !== -1 ? resolve(args[outFlag + 1]) : join(ROOT, "examples", args[1]);
    console.log(`created ${relative(ROOT, generate(args[0], args[1], out)) || out}`);
  } else {
    console.error("usage: new-from-template.mjs <pack|driver-plugin> <name> [--out <dir>] | --check");
    process.exit(2);
  }
}
