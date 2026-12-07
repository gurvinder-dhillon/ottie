#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Release supply chain (PH1-T23, Threat Model T4): what enterprise users and their scanners inspect.
//
//   node scripts/supply-chain.mjs --out <dir> [--tools <dir>] [--fail-on high] [--vex <file>] [--no-scan]
//                                                                               (after `pnpm build`)
//   node scripts/supply-chain.mjs --install-tools <dir>                         (Syft and Grype, checksum-verified)
//
// 1. Packs every publishable npm package (packages/*, plugins/*) and builds the Python packages (wheels and sdists),
//    exactly as they would be published.
// 2. Resolves each one's dependency tree as a user's install would: an npm lockfile over the tarballs (our own
//    packages pinned to the tarballs, never fetched from the registry), and a virtual environment with the wheels.
// 3. Writes a CycloneDX SBOM of each tree (Syft), and scans it (Grype), failing on a high or critical finding that
//    security/vex.openvex.json does not mark as not affecting us.
// 4. Writes SHA256SUMS of everything it produced, and summary.json.
//
// Nothing here runs through a shell; downloaded tools are checked against SHA-256 values pinned below.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Pinned tools: Apache-2.0, from the projects' own GitHub releases, verified by SHA-256 before use. */
export const TOOLS = {
  syft: {
    version: "1.57.2",
    repo: "anchore/syft",
    sha256: {
      linux_amd64: "ad92bd3ec1b94a3df01d4d0aec199afa9c42b72e86da436ff5f837914d32706b",
      linux_arm64: "8efe605309c98798e1ee0cffdcf8c05ca26819b4cd44c0b03650f1e963e9bdb6",
      darwin_amd64: "73c6100bc43fbcc1c99aed3428d859c6289c4076be7e296dde7e427324c15908",
      darwin_arm64: "38afbcc03a9d9afac2d7572432fd2c435e051e03930582ea90f4710ffb515224",
    },
  },
  grype: {
    version: "0.122.1",
    repo: "anchore/grype",
    sha256: {
      linux_amd64: "f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538",
      linux_arm64: "819e5be3d9516432fedb7b6b56df7306c3a16607606dfc05826eefbb00e471da",
      darwin_amd64: "8063aef11b52e6da342068aa6980e92f40b28849eff990c8375a0a8e6b6dfbc5",
      darwin_arm64: "8bbb3c01695d1e954875cf9f7403c5d3cdb652caf763867955fad520e3cd6c00",
    },
  },
};

/** The Python projects that are published (python/<name>). */
export const PYTHON_PACKAGES = ["ottie", "ottie-plugin"];

/** The scan fails on findings of these severities (unless VEX says they do not affect us). */
export const FAIL_ON = "high";
export const VEX_FILE = join(ROOT, "security", "vex.openvex.json");

function run(cmd, args, cwd = ROOT, extra = {}) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...extra });
}

export function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** The publishable npm packages: every non-private package under packages/ and plugins/. */
export function publishableNpmPackages(root = ROOT) {
  const out = [];
  for (const folder of ["packages", "plugins"]) {
    for (const d of readdirSync(join(root, folder), { withFileTypes: true })) {
      const file = join(root, folder, d.name, "package.json");
      if (!d.isDirectory() || !existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, "utf8"));
      if (!pkg.private) out.push({ name: pkg.name, version: pkg.version, dir: join(root, folder, d.name) });
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * The package.json of an install of all our tarballs. `overrides` pins every one of our packages to its tarball
 * wherever it appears in the tree, so none is ever fetched from the registry (where those names may belong to
 * someone else).
 */
export function treeManifest(tarballs) {
  const deps = Object.fromEntries(tarballs.map((t) => [t.name, `file:${t.path}`]));
  return { name: "ottie-release-tree", version: "0.0.0", private: true, dependencies: deps, overrides: deps };
}

/** Lockfile entries of our own packages that did not come from the tarballs: must be empty. */
export function registryLeaks(lock, ownNames) {
  const leaks = [];
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    const name = entry.name ?? path.split("node_modules/").at(-1);
    if (ownNames.has(name) && !(entry.resolved ?? "").startsWith("file:") && !entry.link) leaks.push(path);
  }
  return leaks;
}

/** The OpenVEX statements, or none when the file has none (Grype is then run without --vex). */
export function vexStatements(file = VEX_FILE) {
  if (!existsSync(file)) return [];
  const doc = JSON.parse(readFileSync(file, "utf8"));
  if (doc["@context"] !== "https://openvex.dev/ns/v0.2.0" || !Array.isArray(doc.statements)) {
    throw new Error(`${relative(ROOT, file)} is not an OpenVEX v0.2.0 document`);
  }
  for (const s of doc.statements) {
    if (!s.vulnerability?.name || !Array.isArray(s.products) || !s.status) {
      throw new Error(`${relative(ROOT, file)}: every statement needs vulnerability.name, products and status`);
    }
    if (s.status === "not_affected" && !s.justification && !s.impact_statement) {
      throw new Error(`${relative(ROOT, file)}: ${s.vulnerability.name} is not_affected without a justification`);
    }
  }
  return doc.statements;
}

/** Counts Grype matches by severity, from its JSON report. */
export function findingsBySeverity(report) {
  const counts = {};
  for (const m of report.matches ?? []) {
    const sev = (m.vulnerability?.severity ?? "Unknown").toLowerCase();
    counts[sev] = (counts[sev] ?? 0) + 1;
  }
  return counts;
}

export function platformKey(platform = process.platform, arch = process.arch) {
  const os = { linux: "linux", darwin: "darwin" }[platform];
  const cpu = { x64: "amd64", arm64: "arm64" }[arch];
  if (!os || !cpu) throw new Error(`no pinned Syft/Grype build for ${platform}/${arch}`);
  return `${os}_${cpu}`;
}

/** Downloads Syft and Grype into `dir`, verifies each archive's SHA-256 against the pinned value, and extracts it. */
export async function installTools(dir) {
  mkdirSync(dir, { recursive: true });
  const key = platformKey();
  for (const [tool, t] of Object.entries(TOOLS)) {
    const bin = join(dir, tool);
    if (existsSync(bin) && run(bin, ["version"]).includes(t.version)) continue;
    const asset = `${tool}_${t.version}_${key}.tar.gz`;
    const url = `https://github.com/${t.repo}/releases/download/v${t.version}/${asset}`;
    const res = await globalThis.fetch(url);
    if (!res.ok) throw new Error(`download failed: ${url} (${res.status})`);
    const archive = join(dir, asset);
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    const actual = sha256(archive);
    if (actual !== t.sha256[key]) {
      rmSync(archive);
      throw new Error(`${asset}: SHA-256 ${actual} does not match the pinned ${t.sha256[key]}`);
    }
    run("tar", ["-xzf", archive, "-C", dir, tool]);
    rmSync(archive);
    console.log(`installed ${tool} ${t.version} (${key}, SHA-256 verified)`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (opt("--install-tools")) return installTools(resolve(opt("--install-tools")));

  const out = resolve(opt("--out") ?? join(ROOT, ".supply-chain"));
  const tools = opt("--tools") ? resolve(opt("--tools")) : undefined;
  const scan = !args.includes("--no-scan");
  const failOn = opt("--fail-on") ?? FAIL_ON;
  const vexFile = opt("--vex") ? resolve(opt("--vex")) : VEX_FILE;
  const tool = (name) => (tools ? join(tools, name) : name);
  rmSync(out, { recursive: true, force: true });
  for (const d of ["npm", "python", "sbom", "scan"]) mkdirSync(join(out, d), { recursive: true });

  // 1. Pack.
  const packages = publishableNpmPackages();
  const tarballs = packages.map((p) => {
    const json = JSON.parse(run("pnpm", ["pack", "--json", "--pack-destination", join(out, "npm")], p.dir));
    const file = json.filename ?? json[0]?.filename;
    return { name: p.name, version: p.version, path: resolve(join(out, "npm"), basename(file)) };
  });
  console.log(`packed ${tarballs.length} npm packages`);
  // Both Python projects are published: the SDK and the stdio plugin helper (PH1-T21).
  for (const pkg of PYTHON_PACKAGES) run("uv", ["build", "--package", pkg, "--out-dir", join(out, "python")]);
  const pythonFiles = readdirSync(join(out, "python")).filter((f) => f.endsWith(".whl") || f.endsWith(".tar.gz"));
  const wheels = pythonFiles.filter((f) => f.endsWith(".whl"));
  if (wheels.length !== PYTHON_PACKAGES.length)
    throw new Error(`uv build made ${wheels.length} wheels, expected ${PYTHON_PACKAGES.length}`);
  console.log(`built the Python packages: ${pythonFiles.join(", ")}`);

  // 2. Dependency trees, as users get them.
  const npmTree = join(out, "npm-tree");
  mkdirSync(npmTree);
  writeFileSync(join(npmTree, "package.json"), JSON.stringify(treeManifest(tarballs), null, 2));
  run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], npmTree);
  const lock = JSON.parse(readFileSync(join(npmTree, "package-lock.json"), "utf8"));
  const leaks = registryLeaks(lock, new Set(tarballs.map((t) => t.name)));
  if (leaks.length > 0)
    throw new Error(`our packages resolved from the registry, not the tarballs: ${leaks.join(", ")}`);
  const pyTree = join(out, "py-tree");
  run("uv", ["venv", "--quiet", pyTree]);
  run("uv", [
    "pip",
    "install",
    "--quiet",
    "--python",
    join(pyTree, "bin", "python"),
    ...wheels.map((w) => join(out, "python", w)),
  ]);

  // 3. SBOMs and the scan.
  const vex = vexStatements(vexFile);
  const summary = { packages: { npm: tarballs.map((t) => `${t.name}@${t.version}`), python: pythonFiles } };
  summary.sbom = {};
  summary.scan = {};
  let failed = false;
  for (const [ecosystem, dir] of [
    ["npm", npmTree],
    ["python", pyTree],
  ]) {
    const sbom = join(out, "sbom", `${ecosystem}.cdx.json`);
    run(tool("syft"), [
      "scan",
      `dir:${dir}`,
      "--source-name",
      `ottie-${ecosystem}`,
      "--source-version",
      packages[0]?.version ?? "0.0.0",
      "-q",
      "-o",
      `cyclonedx-json=${sbom}`,
    ]);
    const components = JSON.parse(readFileSync(sbom, "utf8")).components ?? [];
    summary.sbom[ecosystem] = { file: relative(out, sbom), components: components.length };
    console.log(`SBOM ${ecosystem}: ${components.length} components`);
    if (!scan) continue;
    const report = join(out, "scan", `${ecosystem}.grype.json`);
    const result = spawnSync(
      tool("grype"),
      [
        `sbom:${sbom}`,
        "--fail-on",
        failOn,
        ...(vex.length > 0 ? ["--vex", vexFile] : []),
        "-q",
        "-o",
        "table",
        "-o",
        `json=${report}`,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        // Grype's vulnerability database (several GB) lives next to the tools, not in ~/Library/Caches (#198).
        env: tools
          ? { ...process.env, GRYPE_DB_CACHE_DIR: process.env["GRYPE_DB_CACHE_DIR"] ?? join(tools, "grype-db") }
          : process.env,
      },
    );
    if (result.error) throw result.error;
    const counts = existsSync(report) ? findingsBySeverity(JSON.parse(readFileSync(report, "utf8"))) : {};
    const ok = result.status === 0;
    summary.scan[ecosystem] = { file: relative(out, report), findings: counts, failOn, ok };
    console.log(`scan ${ecosystem}: ${ok ? "pass" : "FAIL"} ${JSON.stringify(counts)}`);
    if (result.stdout.trim()) console.log(result.stdout.trim());
    if (!ok) {
      if (result.stderr.trim()) console.error(result.stderr.trim());
      failed = true;
    }
  }

  // 4. Checksums and the summary.
  const files = [
    ...tarballs.map((t) => t.path),
    ...pythonFiles.map((f) => join(out, "python", f)),
    ...readdirSync(join(out, "sbom")).map((f) => join(out, "sbom", f)),
  ];
  writeFileSync(join(out, "SHA256SUMS"), files.map((f) => `${sha256(f)}  ${relative(out, f)}`).join("\n") + "\n");
  summary.vexStatements = vex.length;
  summary.ok = !failed;
  writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(`wrote ${relative(ROOT, out) || out}: SHA256SUMS (${files.length} files), summary.json`);
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
