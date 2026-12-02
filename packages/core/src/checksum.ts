import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PluginConfigEntry } from "@taskwright/protocol";

export class PluginChecksumError extends Error {
  constructor(
    public readonly pluginId: string,
    public readonly expected: string,
    public readonly actual: string,
    public readonly filePath: string,
  ) {
    super(`Checksum mismatch for plugin "${pluginId}" (${filePath}): expected ${expected}, got ${actual}`);
    this.name = "PluginChecksumError";
  }
}

export class PluginVersionMismatchError extends Error {
  constructor(
    public readonly pluginId: string,
    public readonly expectedVersion: string,
    public readonly actualVersion: string,
  ) {
    super(
      `Version mismatch for plugin "${pluginId}": config pins ${expectedVersion}, plugin reported ${actualVersion}`,
    );
    this.name = "PluginVersionMismatchError";
  }
}

export function computeFileSha256(filePath: string): string {
  const bytes = readFileSync(filePath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return `sha256:${digest}`;
}

/**
 * Resolves the file path whose bytes are pinned by `entry.checksum`
 * (Threat Model T4).
 *
 * - For `in-process` plugins, pins the entry module file.
 * - For `stdio` plugins, if `args[0]` resolves to an existing file (e.g. a
 *   Python/JS plugin script invoked via `python3` or `node`), pins that script;
 *   otherwise pins `entry` directly.
 */
export function resolveChecksumTarget(entry: PluginConfigEntry, baseDir: string): string {
  if (entry.host === "in-process") {
    return resolve(baseDir, entry.entry);
  }

  const firstArg = entry.args?.[0];
  if (firstArg !== undefined) {
    const candidate = resolve(baseDir, firstArg);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return resolve(baseDir, entry.entry);
}

export function verifyPluginChecksum(entry: PluginConfigEntry, baseDir: string): string {
  const targetPath = resolveChecksumTarget(entry, baseDir);
  if (!existsSync(targetPath)) {
    throw new Error(`Plugin "${entry.id}" target file not found for checksum verification: ${targetPath}`);
  }

  const actual = computeFileSha256(targetPath);
  if (actual !== entry.checksum) {
    throw new PluginChecksumError(entry.id, entry.checksum, actual, targetPath);
  }

  return targetPath;
}
