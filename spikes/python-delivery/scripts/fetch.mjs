// Downloads the official runtimes this spike packages, verified by SHA-256, into .cache/ (git-ignored).
//   Node: archives from nodejs.org, checked against the release's SHASUMS256.txt.
//   Bun:  installed from the official `bun` npm package (exact version) by `npm ci` in this folder.
// Usage: node scripts/fetch.mjs [--targets=darwin-arm64,linux-x64,win-x64]   (the host target is always fetched)

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

export const NODE_VERSION = "v26.13.0";
export const NODE_TARGETS = {
  "darwin-arm64": { archive: `node-${NODE_VERSION}-darwin-arm64.tar.xz`, binary: "bin/node" },
  "linux-x64": { archive: `node-${NODE_VERSION}-linux-x64.tar.xz`, binary: "bin/node" },
  "win-x64": { archive: `node-${NODE_VERSION}-win-x64.zip`, binary: "node.exe" },
};

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
export const CACHE = join(HERE, ".cache");
const BASE = `https://nodejs.org/dist/${NODE_VERSION}`;

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Returns the path of the extracted node binary for a target, downloading it if needed. */
export function nodeBinaryPath(target) {
  const { archive, binary } = NODE_TARGETS[target];
  return join(CACHE, archive.replace(/\.(tar\.xz|zip)$/, ""), binary);
}

/** Targets to work on: `--targets a,b` on the command line, otherwise all of them. */
export function selectedTargets(argv = process.argv) {
  const flag = argv.find((a) => a.startsWith("--targets="));
  const wanted = flag ? flag.slice("--targets=".length).split(",") : Object.keys(NODE_TARGETS);
  for (const t of wanted) if (!NODE_TARGETS[t]) throw new Error(`unknown target ${t}`);
  return wanted;
}

/** The target this machine can run. */
export const HOST_TARGET = { darwin: "darwin-arm64", linux: "linux-x64", win32: "win-x64" }[process.platform];

async function main() {
  mkdirSync(CACHE, { recursive: true });
  const sums = (await download(`${BASE}/SHASUMS256.txt`)).toString("utf8");
  const targets = new Set([...selectedTargets(), HOST_TARGET]);
  for (const [target, { archive }] of Object.entries(NODE_TARGETS).filter(([t]) => targets.has(t))) {
    const file = join(CACHE, archive);
    const expected = sums.match(new RegExp(`^([0-9a-f]{64})\\s+${archive.replaceAll(".", "\\.")}$`, "m"))?.[1];
    if (!expected) throw new Error(`${archive} not listed in SHASUMS256.txt`);
    if (!existsSync(file) || sha256(readFileSync(file)) !== expected) {
      const data = await download(`${BASE}/${archive}`);
      if (sha256(data) !== expected) throw new Error(`checksum mismatch for ${archive}`);
      writeFileSync(file, data);
    }
    if (!existsSync(nodeBinaryPath(target))) {
      if (process.platform === "win32") {
        // Windows' own bsdtar reads zip; Git's GNU tar may come first on PATH and cannot, so call it explicitly.
        const systemTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
        execFileSync(systemTar, ["-xf", archive], { cwd: CACHE });
      } else if (archive.endsWith(".zip")) {
        execFileSync("unzip", ["-q", "-o", archive], { cwd: CACHE });
      } else {
        execFileSync("tar", ["-xJf", archive], { cwd: CACHE });
      }
    }
    console.log(`${target}: ${archive} verified (sha256 ${expected.slice(0, 12)}…)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
