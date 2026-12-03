import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { computeFileSha256, PluginChecksumError } from "@taskwright/core";
import type { TaskwrightKernel } from "@taskwright/core";
import { definePlugin, PluginConfigEntrySchema } from "@taskwright/protocol";
import type { DefinedPlugin, DriverProvider, PluginConfigEntry } from "@taskwright/protocol";
import { createEnvSecretsPlugin } from "@taskwright/secrets-env";
import type { TaskwrightPluginSpec } from "./config.js";

function isPinnedPluginEntry(spec: TaskwrightPluginSpec): spec is PluginConfigEntry {
  return typeof spec === "object" && spec !== null && "host" in spec && "entry" in spec;
}

function isSecretsSpec(spec: TaskwrightPluginSpec): boolean {
  if (typeof spec === "string") return spec.includes("secrets");
  if ("package" in spec) return spec.package.includes("secrets");
  return spec.id.includes("secrets");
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
  const cliDir = dirname(fileURLToPath(import.meta.url));
  const roots = [resolve(cwd), resolve(process.cwd()), cliDir];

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

  // Final fallback: Node's native ESM resolver (when available outside Vitest).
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

  if (typeof mod["createEnvSecretsPlugin"] === "function") {
    const createSecrets = mod["createEnvSecretsPlugin"] as (opts?: Record<string, unknown>) => DefinedPlugin;
    await kernel.registerPlugin(createSecrets(options));
    return;
  }

  if (typeof mod["createPlaywrightProvider"] === "function") {
    const createPw = mod["createPlaywrightProvider"] as (opts?: Record<string, unknown>) => DriverProvider;
    const driver = createPw({
      headless: true,
      ...(options ?? {}),
      secretResolver: kernel.createDriverSecretResolver(),
    });
    await kernel.registerPlugin(
      definePlugin({
        id: "provider-playwright",
        version: "0.1.0",
        provides: { driver },
      }),
    );
    return;
  }

  if (typeof mod["createAgentDesktopProvider"] === "function") {
    const createDesktop = mod["createAgentDesktopProvider"] as (opts?: Record<string, unknown>) => DriverProvider;
    const driver = createDesktop({
      ...(options ?? {}),
      secretResolver: kernel.createDriverSecretResolver(),
    });
    await kernel.registerPlugin(
      definePlugin({
        id: "provider-agent-desktop",
        version: "0.1.0",
        provides: { driver },
      }),
    );
    return;
  }

  if (isDefinedPlugin(mod["default"])) {
    await kernel.registerPlugin(mod["default"]);
    return;
  }

  throw new Error(`Package "${pkgName}" (${resolvedPath}) does not export a valid Taskwright plugin`);
}

/**
 * Loads plugins declared in `taskwright.config.json` into `kernel`:
 * - Secrets plugins load first so drivers can wire `kernel.createDriverSecretResolver()`.
 * - Pinned ADR-003 entries (`PluginConfigEntry`) verify SHA-256 checksums via `kernel.loadPluginFromConfig`.
 * - In-process package entries resolve from `cwd` (or CLI fallback) and verify optional checksums.
 * - Falls back to `createEnvSecretsPlugin()` if no secrets plugin was configured.
 */
export async function loadConfiguredPlugins(
  kernel: TaskwrightKernel,
  cwd: string,
  plugins: readonly TaskwrightPluginSpec[] | undefined,
): Promise<void> {
  const list = plugins ?? [];
  const ordered = [...list.filter(isSecretsSpec), ...list.filter((p) => !isSecretsSpec(p))];

  // Load secrets plugins first, then ensure a default env secrets provider exists before drivers load.
  const secretSpecs = ordered.filter(isSecretsSpec);
  const otherSpecs = ordered.filter((p) => !isSecretsSpec(p));

  const loadOne = async (spec: TaskwrightPluginSpec): Promise<void> => {
    if (typeof spec === "string") {
      await loadPackagePlugin(kernel, cwd, spec);
    } else if (isPinnedPluginEntry(spec)) {
      const validated = PluginConfigEntrySchema.parse(spec);
      await kernel.loadPluginFromConfig(validated, { baseDir: cwd });
    } else {
      await loadPackagePlugin(kernel, cwd, spec.package, spec.checksum, spec.options);
    }
  };

  for (const spec of secretSpecs) {
    await loadOne(spec);
  }

  if (!kernel.services.has("secrets") && !kernel.plugins.has("secrets-env")) {
    await kernel.registerPlugin(createEnvSecretsPlugin());
  }

  for (const spec of otherSpecs) {
    await loadOne(spec);
  }
}
