#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Release tooling (PH1-T21). The release workflow (.github/workflows/release.yml) runs these steps; each also runs
// locally, so a release can be rehearsed with --dry-run before anything is published.
//
//   node scripts/release.mjs version 0.1.0-alpha.1            set one version on every publishable package
//   node scripts/release.mjs publish-npm <dir> [--dry-run] [--provenance]
//                                                             publish the tarballs in <dir> (from scripts/supply-chain.mjs)
//   node scripts/release.mjs trust-npm [--dry-run]            npm trusted publishing for every npm package (after
//                                                             `npm login`; npm asks for 2FA once, then allows 5 minutes)
//
// What is published is exactly what scripts/supply-chain.mjs packed, scanned and checksummed: the release never packs
// again. Publishing is safe to re-run: a package whose version is already on npm is skipped.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

/** Versions we release: x.y.z, or a pre-release x.y.z-alpha.n, -beta.n, -rc.n. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/;

export function parseVersion(version) {
  const m = VERSION.exec(version);
  if (!m) throw new Error(`"${version}" is not a release version (x.y.z or x.y.z-alpha.n, -beta.n, -rc.n)`);
  return { core: `${m[1]}.${m[2]}.${m[3]}`, pre: m[4], n: m[5] };
}

/** The same version for Python (PEP 440): 0.1.0-alpha.1 -> 0.1.0a1, -beta.2 -> b2, -rc.1 -> rc1. */
export function pep440(version) {
  const { core, pre, n } = parseVersion(version);
  return pre ? `${core}${{ alpha: "a", beta: "b", rc: "rc" }[pre]}${n}` : core;
}

/** The npm dist-tag: a pre-release must not become `latest`, so it goes under its own tag (alpha, beta, rc). */
export function distTag(version) {
  return parseVersion(version).pre ?? "latest";
}

/**
 * The tag a package is published under, given the versions already on npm (#222). Until a package has a stable
 * release, its newest pre-release is `latest`: npm points `latest` at a package's first version anyway, so without
 * this `npx @ottie-ai/mcp@latest` and every unversioned install in the docs and skills would stay on the first alpha.
 * Once a stable version exists, pre-releases go under their own tag and never move `latest`.
 */
export function npmTag(version, publishedVersions = []) {
  const tag = distTag(version);
  if (tag === "latest") return tag;
  return publishedVersions.some((v) => !v.includes("-")) ? tag : "latest";
}

function publishedVersions(name) {
  try {
    const out = execFileSync("npm", ["view", name, "versions", "--json"], { encoding: "utf8", stdio: "pipe" });
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return []; // the package does not exist yet
  }
}

/** Every publishable npm package (non-private, under packages/ and plugins/) and Python project (python/*). */
export function publishable(root = ROOT) {
  const npm = [];
  for (const folder of ["packages", "plugins"]) {
    for (const d of readdirSync(join(root, folder), { withFileTypes: true })) {
      const file = join(root, folder, d.name, "package.json");
      if (!d.isDirectory() || !existsSync(file)) continue;
      if (!JSON.parse(readFileSync(file, "utf8")).private) npm.push(file);
    }
  }
  const python = readdirSync(join(root, "python"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, "python", d.name, "pyproject.toml")))
    .map((d) => join(root, "python", d.name, "pyproject.toml"));
  return { npm: npm.sort(), python: python.sort() };
}

/** Sets `version` on every publishable package; returns the files it changed. */
export function setVersion(version, root = ROOT) {
  parseVersion(version);
  const { npm, python } = publishable(root);
  for (const file of npm) {
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    pkg.version = version;
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  const py = pep440(version);
  for (const file of python) {
    const text = readFileSync(file, "utf8");
    const next = text.replace(/^version = "[^"]*"$/m, `version = "${py}"`);
    if (next === text && !text.includes(`version = "${py}"`)) throw new Error(`${file} has no version line`);
    writeFileSync(file, next);
  }
  return [...npm, ...python];
}

/** The package.json inside an npm tarball. */
function tarballManifest(tgz) {
  return JSON.parse(execFileSync("tar", ["-xzOf", tgz, "package/package.json"], { encoding: "utf8" }));
}

/** Tarballs ordered so each package is published after the packages it depends on. */
export function publishOrder(manifests) {
  const byName = new Map(manifests.map((m) => [m.name, m]));
  const done = new Set();
  const order = [];
  const visit = (m, path = []) => {
    if (done.has(m.name)) return;
    if (path.includes(m.name)) throw new Error(`dependency cycle: ${[...path, m.name].join(" -> ")}`);
    for (const dep of Object.keys({ ...m.dependencies, ...m.peerDependencies })) {
      const d = byName.get(dep);
      if (d) visit(d, [...path, m.name]);
    }
    done.add(m.name);
    order.push(m);
  };
  for (const m of [...manifests].sort((a, b) => (a.name < b.name ? -1 : 1))) visit(m);
  return order;
}

function alreadyPublished(name, version) {
  try {
    return (
      execFileSync("npm", ["view", `${name}@${version}`, "version"], { encoding: "utf8", stdio: "pipe" }).trim() ===
      version
    );
  } catch {
    return false; // not found (or the package does not exist yet)
  }
}

function publishNpm(dir, { dryRun, provenance }) {
  const tarballs = readdirSync(dir)
    .filter((f) => f.endsWith(".tgz"))
    .map((f) => ({ file: join(dir, f), ...tarballManifest(join(dir, f)) }));
  if (tarballs.length === 0) throw new Error(`no tarballs in ${dir}`);
  const versions = new Set(tarballs.map((t) => t.version));
  if (versions.size !== 1) throw new Error(`the tarballs disagree on the version: ${[...versions].join(", ")}`);
  const [version] = versions;
  for (const t of publishOrder(tarballs)) {
    if (!dryRun && alreadyPublished(t.name, t.version)) {
      console.log(`skip     ${t.name}@${t.version} (already on npm)`);
      continue;
    }
    const tag = npmTag(version, publishedVersions(t.name));
    const args = ["publish", t.file, "--access", "public", "--tag", tag];
    if (provenance) args.push("--provenance");
    if (dryRun) args.push("--dry-run");
    execFileSync("npm", args, { stdio: ["ignore", "ignore", "inherit"] });
    console.log(
      `${dryRun ? "dry-run " : "published"} ${t.name}@${t.version} (tag ${tag}${provenance ? ", provenance" : ""})`,
    );
  }
}

/** The repository, workflow and environment npm trusts to publish (the release workflow's publish-npm job). */
export const NPM_TRUST = { repository: "gurvinder-dhillon/ottie", file: "release.yml", environment: "npm" };

/** The `npm trust github` arguments that let the release workflow publish `name` with OIDC (no token). */
export function npmTrustArgs(name, { dryRun = false } = {}) {
  const args = ["trust", "github", name, "--file", NPM_TRUST.file, "--repository", NPM_TRUST.repository];
  args.push("--environment", NPM_TRUST.environment, "--allow-publish", "--yes");
  if (dryRun) args.push("--dry-run");
  return args;
}

/** The names of every publishable npm package. */
export function npmPackageNames(root = ROOT) {
  return publishable(root).npm.map((file) => JSON.parse(readFileSync(file, "utf8")).name);
}

function trustNpm({ dryRun }) {
  const failed = [];
  for (const name of npmPackageNames()) {
    console.log(`trust    ${name}`);
    try {
      execFileSync("npm", npmTrustArgs(name, { dryRun }), { stdio: "inherit" });
    } catch {
      failed.push(name); // npm printed why (for example: not logged in, or a trust relationship already exists)
    }
  }
  if (failed.length > 0) throw new Error(`npm trust failed for ${failed.length}: ${failed.join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === "version" && arg) {
      const files = setVersion(arg);
      console.log(`version ${arg} (Python ${pep440(arg)}) set on ${files.length} packages`);
    } else if (cmd === "publish-npm" && arg) {
      publishNpm(resolve(arg), {
        dryRun: process.argv.includes("--dry-run"),
        provenance: process.argv.includes("--provenance"),
      });
    } else if (cmd === "trust-npm") {
      trustNpm({ dryRun: process.argv.includes("--dry-run") });
    } else {
      console.error(
        "usage: release.mjs version <x.y.z[-alpha.n]> | publish-npm <dir> [--dry-run] [--provenance] | trust-npm [--dry-run]",
      );
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
