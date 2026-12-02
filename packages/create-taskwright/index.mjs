#!/usr/bin/env node
// create-taskwright: start a Taskwright pack or plugin from a template (ADR-006). Zero dependencies.
//
//   npm create taskwright@latest -- pack my-pack              -> ./my-pack
//   npm create taskwright@latest -- driver-plugin my-driver --out path/to/my-driver
//
// Inside the Taskwright repository (maintainers):
//   pnpm new pack my-pack                                     -> examples/my-pack, using workspace:* dependencies
//   pnpm check:templates                                      -> fails if examples/ drifted from the templates
//
// The only placeholder is `__name__` (a lowercase package name, also used as the plugin id). Outside the
// repository, `workspace:*` dependencies become `^<version of this package>`: Taskwright packages are released
// together, at one version.

import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TEMPLATES = join(HERE, "templates");
const VERSION = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")).version;
// When run from a checkout of the repository, generated code may use workspace:* dependencies.
const REPO = resolve(HERE, "..", "..");
const IN_REPO = existsSync(join(REPO, "pnpm-workspace.yaml")) && existsSync(join(REPO, "packages", "protocol"));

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

export function templates() {
  return readdirSync(TEMPLATES).filter((t) => statSync(join(TEMPLATES, t)).isDirectory());
}

/**
 * Copies a template to `out`, replacing `__name__`. With `workspace: false`, `workspace:*` dependency
 * ranges become `^<version>`, so the result installs from npm.
 */
export function generate(template, name, out, { workspace = false, version = VERSION } = {}) {
  if (!NAME.test(name)) throw new Error(`name "${name}" must be lowercase letters, digits and '-'`);
  const source = join(TEMPLATES, template);
  if (!templates().includes(template)) {
    throw new Error(`unknown template "${template}" (available: ${templates().join(", ")})`);
  }
  if (existsSync(out)) throw new Error(`${out} already exists`);
  cpSync(source, out, { recursive: true, filter: (path) => !SKIP.has(path.split(/[\\/]/).pop()) });
  for (const file of files(out)) {
    let text = readFileSync(file, "utf8");
    const before = text;
    text = text.replaceAll("__name__", name);
    if (!workspace && file.endsWith(`${sep}package.json`)) text = text.replaceAll('"workspace:*"', `"^${version}"`);
    if (text !== before) writeFileSync(file, text);
  }
  return out;
}

export function check() {
  const work = mkdtempSync(join(tmpdir(), "tw-templates-"));
  const problems = [];
  try {
    for (const { template, name } of EXAMPLES) {
      const expected = generate(template, name, join(work, name), { workspace: true });
      const actual = join(REPO, "examples", name);
      const list = (dir) =>
        existsSync(dir)
          ? files(dir)
              .map((f) => relative(dir, f))
              .sort()
          : [];
      const want = list(expected);
      const have = list(actual);
      for (const f of want) {
        if (!have.includes(f)) problems.push(`examples/${name}/${f} is missing`);
        else if (readFileSync(join(expected, f), "utf8") !== readFileSync(join(actual, f), "utf8")) {
          problems.push(`examples/${name}/${f} differs from the ${template} template`);
        }
      }
      for (const f of have)
        if (!want.includes(f)) problems.push(`examples/${name}/${f} is not in the ${template} template`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return problems;
}

function main(args) {
  if (args[0] === "--check") {
    if (!IN_REPO) throw new Error("--check runs only in a checkout of the Taskwright repository");
    const problems = check();
    if (problems.length) {
      console.error(`templates check FAILED:\n  - ${problems.join("\n  - ")}`);
      console.error("Regenerate with: pnpm new <template> <name> (after removing the example)");
      process.exit(1);
    }
    console.log(`templates check passed: ${EXAMPLES.map((e) => `${e.name} (${e.template})`).join(", ")}`);
    return;
  }
  const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--out");
  if (positional.length !== 2 || args.includes("--help")) {
    console.error(`usage: create-taskwright <${templates().join("|")}> <name> [--out <dir>]`);
    process.exit(args.includes("--help") ? 0 : 2);
  }
  const [template, name] = positional;
  const outFlag = args.indexOf("--out");
  // From a checkout, new projects go to examples/ unless --out says otherwise.
  const inCheckout = IN_REPO && (resolve(process.cwd()) + sep).startsWith(REPO + sep);
  const defaultOut = inCheckout ? join(REPO, "examples", name) : resolve(name);
  const out = outFlag !== -1 ? resolve(args[outFlag + 1]) : defaultOut;
  const workspace = IN_REPO && (out + sep).startsWith(REPO + sep);
  generate(template, name, out, { workspace });
  console.log(`created ${relative(process.cwd(), out) || out} from the ${template} template`);
  console.log(
    workspace
      ? "next: pnpm install && pnpm --filter " + name + " test"
      : `next: cd ${relative(process.cwd(), out) || "."} && npm install && npm test`,
  );
}

// npm runs bins through a symlink, so compare real paths.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`create-taskwright: ${error.message}`);
    process.exit(1);
  }
}
