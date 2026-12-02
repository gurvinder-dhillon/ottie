// Shared helpers for the G-S01 spike scripts (macOS: spike.mjs, Windows: spike-windows.mjs).

import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { arch, platform, release } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = dirname(createRequire(import.meta.url).resolve("agent-desktop/package.json"));

// On Windows, call the native executable: `bin/agent-desktop` is a JavaScript launcher whose .cmd shim
// is only wired up by a postinstall script, which current npm versions block by default.
export const BIN =
  process.platform === "win32"
    ? join(PACKAGE_DIR, "bin", `agent-desktop-win32-${arch()}.exe`)
    : join(PACKAGE_DIR, "bin", "agent-desktop");

export const timings = {};
export const checks = [];

/** Runs one agent-desktop command and resolves with its JSON envelope. */
export function ad(args, { allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    execFile(BIN, args, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      (timings[args[0]] ??= []).push(performance.now() - started);
      let envelope;
      try {
        envelope = JSON.parse(stdout);
      } catch {
        reject(new Error(`non-JSON output from "${args[0]}": ${String(stdout).slice(0, 300)} ${error ?? ""}`));
        return;
      }
      if (!envelope.ok && !allowFail) {
        reject(new Error(`${args.join(" ")} -> ${envelope.error?.code}: ${envelope.error?.message}`));
        return;
      }
      resolve(envelope);
    });
  });
}

export function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? "" : String(detail) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

export function* walk(node) {
  if (!node) return;
  yield node;
  for (const child of node.children ?? []) yield* walk(child);
}

export function findNode(tree, predicate) {
  for (const node of walk(tree)) if (predicate(node)) return node;
  return null;
}

export function trimTree(node, depth = 0) {
  if (!node || depth > 8) return undefined;
  return {
    role: node.role,
    name: node.name,
    ...(node.value !== undefined && { value: node.value }),
    ...(node.ref_id && { ref: node.ref_id }),
    ...(node.children?.length && { children: node.children.map((c) => trimTree(c, depth + 1)).filter(Boolean) }),
  };
}

export function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    median: Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10,
    max: Math.round(sorted.at(-1)),
  };
}

export async function timed(fn) {
  const started = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - started) };
}

export function baseResults(spike) {
  return {
    spike,
    os: { platform: platform(), release: release(), arch: arch() },
    node: process.version,
    startedAt: new Date().toISOString(),
  };
}

/** Adds check totals and latency, writes results/<name>.json, sets the exit code. */
export function finish(results, name) {
  results.checks = checks;
  results.latencyMs = Object.fromEntries(Object.entries(timings).map(([cmd, ms]) => [cmd, stats(ms)]));
  results.passed = checks.filter((c) => c.ok).length;
  results.failed = checks.length - results.passed;
  mkdirSync(join(HERE, "results"), { recursive: true });
  const out = join(HERE, "results", `${name}.json`);
  writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`\n${results.passed} passed, ${results.failed} failed -> ${out}`);
  process.exitCode = results.failed ? 1 : 0;
}
