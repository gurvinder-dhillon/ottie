// SPDX-License-Identifier: Apache-2.0
// Configured plugin loader for `taskwright.config.json` (PH0-T24, PH1-T29, PH1-T42).
// Shared by `@taskwright/sdk` (`createLocalRuntime`) and `@taskwright/cli` (`taskwright run` / `dev`).

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { computeFileSha256, PluginChecksumError } from "@taskwright/core";
import type { TaskwrightKernel } from "@taskwright/core";
import { PluginConfigEntrySchema } from "@taskwright/protocol";
import type { DefinedPlugin, PluginConfigEntry, PluginFactory } from "@taskwright/protocol";
import { createEnvSecretsPlugin } from "@taskwright/secrets-env";
import type { TaskwrightPluginSpec } from "./config.js";

function isPinnedPluginEntry(spec: TaskwrightPluginSpec): spec is PluginConfigEntry {
  return typeof spec === "object" && spec !== null && "host" in spec && "entry" in spec;
}

function extractEsmEntry(pkg: { main?: string; exports?: unknown }): string | undefined {
  if (typeof pkg.exports === "string") return pkg.exports;
  if (pkg.exports && typeof pkg.exports === "object") {
    const root = (pkg.exports as Record<string, unknown>)["."] ?? pkg.exports;
    if (typeof root === "string") return root;
    if (root && typeof root === "object") {
      const obj = root as Record<string, unknown>;
      if (typeof obj["import"] === "string") return obj["import"];
      if (typeof obj["default"] === "string") return obj["default"];
    }
  }
  return pkg.main;
}

function resolvePackageEntry(pkgName: string, cwd: string): string {
  const sdkDir = dirname(fileURLToPath(import.meta.url));
  const roots = [resolve(cwd), resolve(process.cwd()), sdkDir];

  for (const startDir of roots) {
    let dir = startDir;
    for (;;) {
      const pkgJsonPath = join(dir, "node_modules", pkgName, "package.json");
      if (existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { main?: string; exports?: unknown };
        const rel = extractEsmEntry(pkg) ?? "index.js";
        return resolve(dirname(pkgJsonPath), rel);
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  try {
    const resolvedUrl = import.meta.resolve(pkgName);
    if (resolvedUrl.startsWith("file://")) {
      return fileURLToPath(resolvedUrl);
    }
  } catch {
    // Fall through to clear error below.
  }

  throw new Error(
    `Configured plugin package "${pkgName}" could not be resolved from ${cwd}. Install it in your project first.`,
  );
}

/** Where a plugin package resolves from `cwd` (the same rules the loader uses), or `undefined` if it does not. */
export function resolvePluginPackage(pkgName: string, cwd: string): string | undefined {
  try {
    return resolvePackageEntry(pkgName, cwd);
  } catch {
    return undefined;
  }
}

function isDefinedPlugin(value: unknown): value is DefinedPlugin {
  return (
    typeof value === "object" &&
    value !== null &&
    "manifest" in value &&
    "provides" in value &&
    typeof (value as { manifest?: { id?: unknown } }).manifest?.id === "string"
  );
}

async function loadPackagePlugin(
  kernel: TaskwrightKernel,
  cwd: string,
  pkgName: string,
  checksum?: string,
  options?: Record<string, unknown>,
): Promise<void> {
  const resolvedPath = resolvePackageEntry(pkgName, cwd);

  if (checksum !== undefined) {
    const actual = computeFileSha256(resolvedPath);
    if (actual !== checksum) {
      throw new PluginChecksumError(pkgName, checksum, actual, resolvedPath);
    }
  }

  const mod = (await import(pathToFileURL(resolvedPath).href)) as Record<string, unknown>;

  if (typeof mod["createPlugin"] === "function") {
    const factory = mod["createPlugin"] as PluginFactory;
    const plugin = await factory({
      secretResolver: kernel.createDriverSecretResolver(),
      options: options ?? {},
    });
    if (!isDefinedPlugin(plugin)) {
      throw new Error(
        `Package "${pkgName}" (${resolvedPath}) createPlugin(context) did not return a valid DefinedPlugin`,
      );
    }
    await kernel.registerPlugin(plugin);
    return;
  }

  if (isDefinedPlugin(mod["default"])) {
    await kernel.registerPlugin(mod["default"]);
    return;
  }

  throw new Error(
    `Package "${pkgName}" (${resolvedPath}) must export createPlugin(context) or a default DefinedPlugin`,
  );
}

/**
 * Loads plugins declared in `taskwright.config.json` into `kernel`:
 * - Every package plugin uses the standard `createPlugin(context)` factory
 *   (receiving the kernel's lazy masking `secretResolver` and configured
 *   `options`) or a default `DefinedPlugin` export.
 * - Pinned ADR-003 entries (`PluginConfigEntry`) verify SHA-256 checksums via
 *   `kernel.loadPluginFromConfig`.
 * - Secrets providers are recognised by the `"secrets"` service they declare
 *   (ADR-006); if none was declared after loading configured plugins, falls
 *   back to `createEnvSecretsPlugin()`.
 */
export async function loadConfiguredPlugins(
  kernel: TaskwrightKernel,
  cwd: string,
  plugins: readonly TaskwrightPluginSpec[] | undefined,
): Promise<void> {
  const list = plugins ?? [];

  for (const spec of list) {
    if (typeof spec === "string") {
      await loadPackagePlugin(kernel, cwd, spec);
    } else if (isPinnedPluginEntry(spec)) {
      const validated = PluginConfigEntrySchema.parse(spec);
      await kernel.loadPluginFromConfig(validated, { baseDir: cwd });
    } else {
      await loadPackagePlugin(kernel, cwd, spec.package, spec.checksum, spec.options);
    }
  }

  if (!kernel.services.has("secrets")) {
    await kernel.registerPlugin(createEnvSecretsPlugin());
  }
}
