#!/usr/bin/env node
// Decides which parts of the `ci` workflow a pull request needs (#220). One job runs them all, so the install, the
// build and GitHub's per-job rounding to the minute are paid once; this script turns the PR's changed files into
// step switches. The patterns are the path filters the separate docs, python and web-fixtures workflows used to
// have, with the browser tests narrowed to source files.
//
//   node scripts/ci-changes.mjs [--base <ref>] [--all]   prints the switches; on Actions also writes $GITHUB_OUTPUT
//
// Outputs: ts, docs, python, web (run that part), and affected (unit tests of changed packages and their
// dependents only; false runs every package's tests).

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WORKFLOW = ".github/workflows/ci.yml";

/** The TypeScript part: format, lint, build, unit tests and the repository checks. */
const TS = [
  "packages/**",
  "plugins/**",
  "examples/**",
  "scripts/**",
  "skills/**",
  "fixtures/**", // read by unit tests (the web fixture, the desktop lock)
  "python/ottie-plugin/**", // the stdio plugin helper, used by the core and CLI plugin tests
  "docs/reference/**",
  "docs/getting-started/**",
  "docs/concepts/**",
  "docs/guides/**",
  "docs/agents/**",
  "docs/.vitepress/**",
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "turbo.json",
  "tsconfig.base.json",
  "eslint.config.mjs",
  ".prettierrc*",
  ".prettierignore",
  WORKFLOW,
];

/** The docs part: the docs check (links, nav, manifest) and the VitePress build. */
const DOCS = ["docs/**", "**/*.md", "scripts/check-docs.mjs", "package.json", "pnpm-lock.yaml", WORKFLOW];

/** The Python part: Ruff and pytest. */
const PYTHON = [
  "python/**",
  "docs/reference/python.md",
  "scripts/**/*.py",
  "examples/**/*.py",
  "pyproject.toml",
  "uv.lock",
  "packages/protocol/schemas/**", // the Python SDK's protocol models are generated from these
  WORKFLOW,
];

/** Packages whose source the browser tests exercise. A README or a plain unit test there does not start Chromium. */
const WEB_PACKAGES = [
  "plugins/provider-playwright",
  "packages/sdk-ts",
  "packages/playwright-test",
  "packages/cli",
  "packages/mcp",
  "packages/journal",
  "packages/locators",
  "packages/provider-tck",
  "packages/protocol",
  "packages/trace",
];

/** Whole folders the browser tests run (examples, exit suites, the fixture, the Python SDK on the kernel). */
const WEB_FOLDERS = [
  "examples/hybrid-web-desktop/**",
  "examples/phase1-exit/**",
  "examples/reference/**",
  "examples/orchestrators/**",
  "examples/python-plugin/**",
  "python/ottie/src/**",
  "python/ottie/tests/test_kernel.py",
  "python/ottie/tests/test_library.py",
  "python/ottie/pyproject.toml",
  "python/ottie-plugin/src/**",
  "fixtures/web/**",
  "scripts/e2e-quickstart.mjs",
  "docs/getting-started/quickstart.md",
  "pnpm-lock.yaml",
  "uv.lock",
  WORKFLOW,
];

/**
 * Files outside a package that unit tests read, or that every package depends on. `turbo --affected` only sees
 * changes inside packages, so any change outside them (except docs, skills and Markdown, which no package test reads)
 * runs every package's tests.
 */
const AFFECTED_SAFE = [
  "packages/**",
  "plugins/**",
  "examples/**",
  "docs/**",
  "skills/**",
  "python/ottie/**",
  "**/*.md",
];
const AFFECTED_UNSAFE = ["examples/python-plugin/**"]; // read by the core and CLI plugin tests, not a TS package

/** A small glob: `**` matches any path (including none), `*` any run of characters except `/`. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

const matcher = (globs) => {
  const res = globs.map(globToRegExp);
  return (file) => res.some((r) => r.test(file));
};

const isTs = matcher(TS);
const isDocs = matcher(DOCS);
const isPython = matcher(PYTHON);
const isWebFolder = matcher(WEB_FOLDERS);
const isAffectedSafe = matcher(AFFECTED_SAFE);
const isAffectedUnsafe = matcher(AFFECTED_UNSAFE);

const UNIT_TEST = /\.test\.(?:ts|mts|mjs|js)$/;
const BROWSER_TEST = /\.(?:browser|integration|exit)\.test\.(?:ts|mts|mjs|js)$/;

function isWeb(file) {
  if (isWebFolder(file)) return !file.endsWith(".md");
  for (const pkg of WEB_PACKAGES) {
    if (file === `${pkg}/package.json`) return true;
    if (file.startsWith(`${pkg}/src/`)) return !UNIT_TEST.test(file) || BROWSER_TEST.test(file);
  }
  return false;
}

/** The step switches for a list of changed files (repository-relative, `/`-separated). */
export function classify(files) {
  return {
    ts: files.some(isTs),
    docs: files.some(isDocs),
    python: files.some(isPython),
    web: files.some(isWeb),
    affected: files.every((f) => isAffectedSafe(f) && !isAffectedUnsafe(f)),
  };
}

export const ALL = Object.freeze({ ts: true, docs: true, python: true, web: true, affected: false });

function changedFiles(base) {
  const out = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

function main(argv) {
  const all = argv.includes("--all");
  const baseAt = argv.indexOf("--base");
  const base = baseAt >= 0 ? argv[baseAt + 1] : "origin/main";
  const files = all ? [] : changedFiles(base);
  const result = all ? ALL : classify(files);
  if (!all) console.log(`${files.length} changed file(s) against ${base}`);
  for (const [key, value] of Object.entries(result)) console.log(`${key}=${value}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(result)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
