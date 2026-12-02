// Builds the stand-in kernel as a single executable for each target, with Node SEA and with Bun,
// ad-hoc signs the macOS outputs (an unsigned executable is killed at launch on Apple Silicon),
// and records raw and compressed sizes in results/executables.json.
// Usage: node scripts/fetch.mjs && node scripts/build.mjs [--targets=...]

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { HOST_TARGET, NODE_VERSION, nodeBinaryPath, selectedTargets } from "./fetch.mjs";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(HERE, "dist", "exe");
// Bun's npm package ships a placeholder `bin/bun.exe` that its postinstall replaces with the platform
// binary from @oven/bun-<platform>. Depending on whether install scripts ran, the real binary is in one
// of these places; use the first that actually runs.
const BUN_CANDIDATES = {
  "darwin-arm64": ["@oven/bun-darwin-aarch64/bin/bun", "bun/bin/bun.exe"],
  "linux-x64": ["@oven/bun-linux-x64/bin/bun", "bun/bin/bun.exe"],
  "win-x64": ["@oven/bun-windows-x64/bin/bun.exe", "bun/bin/bun.exe"],
};
function resolveBun() {
  for (const candidate of BUN_CANDIDATES[HOST_TARGET]) {
    const file = join(HERE, "node_modules", candidate);
    if (spawnSync(file, ["--version"], { encoding: "utf8" }).status === 0) return file;
  }
  throw new Error(`no runnable Bun binary found in node_modules for ${HOST_TARGET}`);
}
const BUN = resolveBun();
const BUN_TARGETS = { "darwin-arm64": "bun-darwin-arm64", "linux-x64": "bun-linux-x64", "win-x64": "bun-windows-x64" };
const ENTRY = join(HERE, "kernel", "main.mjs");
const HOST_NODE = nodeBinaryPath(HOST_TARGET);

const exeName = (runtime, target) => `${runtime}-${target}${target.startsWith("win") ? ".exe" : ""}`;
const mb = (bytes) => Math.round((bytes / 1e6) * 10) / 10;

function buildNodeSea(target) {
  const output = join(OUT, exeName("node", target));
  const config = join(OUT, `sea-${target}.json`);
  writeFileSync(
    config,
    JSON.stringify({
      main: ENTRY,
      mainFormat: "module",
      output,
      executable: nodeBinaryPath(target),
      disableExperimentalSEAWarning: true,
    }),
  );
  execFileSync(HOST_NODE, ["--build-sea", config], { stdio: "pipe" });
  rmSync(config);
  return output;
}

function buildBun(target) {
  const output = join(OUT, exeName("bun", target));
  execFileSync(BUN, ["build", "--compile", `--target=${BUN_TARGETS[target]}`, ENTRY, "--outfile", output], {
    stdio: "pipe",
  });
  return output;
}

/** codesign -dv reports on stderr: "Signature=adhoc", a Developer ID authority, or "not signed at all". */
function signedState(file) {
  const { stderr } = spawnSync("codesign", ["-dv", file], { encoding: "utf8" });
  if (/not signed at all/.test(stderr)) return "unsigned";
  return stderr.match(/Signature=(\S+)/)?.[1] ?? (stderr.match(/Authority=([^\n]+)/)?.[1] || "unknown");
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const executables = [];
for (const target of selectedTargets()) {
  for (const [runtime, build] of [
    ["node", buildNodeSea],
    ["bun", buildBun],
  ]) {
    const file = build(target);
    let signature = "n/a";
    if (target.startsWith("darwin") && process.platform === "darwin") {
      const asBuilt = signedState(file);
      execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "pipe" });
      signature = `${asBuilt} as built -> ${signedState(file)}`;
    }
    const raw = statSync(file).size;
    const compressed = deflateRawSync(readFileSync(file), { level: 9 }).length;
    executables.push({
      runtime,
      target,
      file: `dist/exe/${exeName(runtime, target)}`,
      rawMB: mb(raw),
      deflatedMB: mb(compressed),
      signature,
    });
    console.log(
      `${runtime.padEnd(4)} ${target.padEnd(13)} raw ${String(mb(raw)).padStart(6)} MB  deflated ${String(mb(compressed)).padStart(5)} MB  ${signature}`,
    );
  }
}

mkdirSync(join(HERE, "results"), { recursive: true });
const bunVersion = execFileSync(BUN, ["--version"], { encoding: "utf8" }).trim();
writeFileSync(
  join(HERE, "results", `executables-${process.platform}.json`),
  `${JSON.stringify({ node: NODE_VERSION, bun: bunVersion, pypiDefaultLimitMB: 100, executables }, null, 2)}\n`,
);
