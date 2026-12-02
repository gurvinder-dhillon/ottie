#!/usr/bin/env node
// Fails if a publishable package is not ready to publish (PH0-T19). Zero dependencies.
//
//   node scripts/check-packages.mjs           metadata of every npm and Python package
//   node scripts/check-packages.mjs --pack    also `npm pack --dry-run` each npm package (run after `pnpm build`)
//
// npm packages (packages/*, plugins/*): README.md, description, Apache-2.0 licence, repository.directory equal to
// the package's own folder, engines.node, `files` that ship README.md, and every `exports` target inside `files`.
// Example packages (examples/*) must be private. Python packages (python/*): README, description, licence and a
// repository URL in pyproject.toml.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LICENCE = "Apache-2.0";
const problems = [];
const checked = [];

function dirsIn(folder) {
  const path = join(ROOT, folder);
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(path, d.name));
}

function exportTargets(exports) {
  if (typeof exports === "string") return [exports];
  if (!exports || typeof exports !== "object") return [];
  return Object.values(exports).flatMap(exportTargets);
}

function shipped(files, target) {
  const path = target.replace(/^\.\//, "");
  return files.some((f) => !f.startsWith("!") && (path === f || path.startsWith(f.replace(/\/$/, "") + "/")));
}

export function checkNpmPackage(dir, pkg) {
  const where = relative(ROOT, dir);
  const out = [];
  if (pkg.private) return out;
  if (!existsSync(join(dir, "README.md"))) out.push(`${where}: README.md is missing`);
  if (!pkg.description) out.push(`${where}: "description" is missing`);
  if (pkg.license !== LICENCE) out.push(`${where}: "license" must be ${LICENCE}, found ${pkg.license}`);
  if (pkg.repository?.directory !== where) {
    out.push(`${where}: "repository.directory" must be "${where}", found ${pkg.repository?.directory}`);
  }
  if (!pkg.repository?.url) out.push(`${where}: "repository.url" is missing`);
  if (!pkg.engines?.node) out.push(`${where}: "engines.node" is missing`);
  if (!Array.isArray(pkg.files)) {
    out.push(`${where}: "files" is missing (without it npm publishes everything, tests and sources included)`);
  } else {
    if (!pkg.files.includes("README.md")) out.push(`${where}: "files" does not ship README.md`);
    for (const t of [pkg.main, pkg.types, ...exportTargets(pkg.exports)].filter(Boolean)) {
      if (!shipped(pkg.files, t.replace(/\*.*$/, ""))) out.push(`${where}: "${t}" is exported but not in "files"`);
    }
  }
  return out;
}

function checkPack(dir, pkg) {
  const where = relative(ROOT, dir);
  const builds = [pkg.main, ...exportTargets(pkg.exports)].some((t) => t?.startsWith("./dist/"));
  const [result] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: dir, encoding: "utf8" }));
  const files = result.files.map((f) => f.path);
  const out = [];
  for (const need of ["README.md", "package.json"]) if (!files.includes(need)) out.push(`${where}: pack lacks ${need}`);
  if (builds && !files.some((f) => f.startsWith("dist/")))
    out.push(`${where}: pack has no dist/ (run pnpm build first)`);
  // Templates ship their own sources and tests on purpose; nothing else may.
  for (const f of files.filter((f) => !f.startsWith("templates/") && /\.test\.|^src\/|^test-fixtures\//.test(f)))
    out.push(`${where}: pack ships ${f}`);
  return { out, count: files.length, size: result.size };
}

function checkPython(dir) {
  const where = relative(ROOT, dir);
  const file = join(dir, "pyproject.toml");
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  const out = [];
  const readme = /^readme\s*=\s*"([^"]+)"/m.exec(text)?.[1];
  if (!readme || !existsSync(join(dir, readme))) out.push(`${where}: "readme" is missing or points to no file`);
  if (!/^description\s*=\s*"[^"]+"/m.test(text)) out.push(`${where}: "description" is missing`);
  if (!new RegExp(`^license\\s*=.*${LICENCE}`, "m").test(text)) out.push(`${where}: "license" must be ${LICENCE}`);
  if (!/^\[project\.urls\][\s\S]*?^Repository\s*=/m.test(text))
    out.push(`${where}: [project.urls] Repository is missing`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pack = process.argv.includes("--pack");
  for (const dir of [...dirsIn("packages"), ...dirsIn("plugins")]) {
    const file = join(dir, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    problems.push(...checkNpmPackage(dir, pkg));
    if (pack && !pkg.private) {
      const { out, count, size } = checkPack(dir, pkg);
      problems.push(...out);
      checked.push(`${pkg.name} (${count} files, ${(size / 1024).toFixed(1)} kB packed)`);
    } else {
      checked.push(pkg.name);
    }
  }
  for (const dir of dirsIn("examples")) {
    const file = join(dir, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    if (!pkg.private)
      problems.push(`${relative(ROOT, dir)}: examples must be "private": true, so they are never published`);
    checked.push(`${pkg.name} (example, private)`);
  }
  for (const dir of dirsIn("python")) {
    const out = checkPython(dir);
    problems.push(...out);
    if (existsSync(join(dir, "pyproject.toml"))) checked.push(`${relative(ROOT, dir)} (Python)`);
  }
  if (problems.length) {
    console.error(`package check FAILED:\n  - ${problems.join("\n  - ")}`);
    process.exit(1);
  }
  console.log(`package check passed:\n  - ${checked.join("\n  - ")}`);
}
