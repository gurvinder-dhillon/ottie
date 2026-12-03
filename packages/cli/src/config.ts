import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Json, Workflow } from "@taskwright/sdk";
import type { PluginConfigEntry, z } from "@taskwright/protocol";

export interface PackagePluginConfigEntry {
  readonly package: string;
  readonly checksum?: string;
  readonly options?: Record<string, unknown>;
}

/**
 * A plugin entry in `taskwright.config.json`:
 * - shorthand npm/workspace package name (e.g. `"@taskwright/provider-playwright"`),
 * - package object with optional checksum and options, or
 * - full ADR-003 `PluginConfigEntry` (in-process or stdio, pinned by version and SHA-256 checksum).
 */
export type TaskwrightPluginSpec = string | PackagePluginConfigEntry | PluginConfigEntry;

export interface TaskwrightConfig {
  /** The project name, recorded on every run (ADR-007 §2.4). */
  readonly name?: string;
  readonly journal?: string;
  /** The default environment for runs (`dev` when absent; `--env` overrides it). */
  readonly environment?: string;
  /** Plugins loaded into the kernel for `taskwright run` and `taskwright dev` (PH0-T24). */
  readonly plugins?: readonly TaskwrightPluginSpec[];
}

export const DEFAULT_JOURNAL_PATH = ".taskwright/journal.db";

/**
 * Reads `taskwright.config.json` from `cwd` when present.
 */
export function loadProjectConfig(cwd: string): TaskwrightConfig {
  const configPath = resolve(cwd, "taskwright.config.json");
  if (!existsSync(configPath)) {
    return {};
  }
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid taskwright.config.json at ${configPath}: expected a JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  const plugins = Array.isArray(obj["plugins"]) ? (obj["plugins"] as TaskwrightPluginSpec[]) : undefined;
  return {
    ...(typeof obj["name"] === "string" ? { name: obj["name"] } : {}),
    ...(typeof obj["journal"] === "string" ? { journal: obj["journal"] } : {}),
    ...(typeof obj["environment"] === "string" ? { environment: obj["environment"] } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
  };
}

/**
 * Resolves the SQLite journal path from `--db`, `taskwright.config.json`, or the default.
 */
/**
 * The project and environment recorded on runs: the config's `name` (or the folder name, made lowercase), and
 * `--env`, the config's `environment`, or `dev`.
 */
export function resolveRunScope(cwd: string, env?: string): { project: string; environment: string } {
  const config = loadProjectConfig(cwd);
  const fromFolder =
    basename(resolve(cwd))
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-._]+|-+$/g, "") || "default";
  return { project: config.name ?? fromFolder, environment: env ?? config.environment ?? "dev" };
}

export function resolveJournalPath(cwd: string, explicitDb?: string): string {
  const config = loadProjectConfig(cwd);
  const raw = explicitDb ?? config.journal ?? DEFAULT_JOURNAL_PATH;
  const full = resolve(cwd, raw);
  mkdirSync(dirname(full), { recursive: true });
  return full;
}

function isWorkflowLike(value: unknown): value is Workflow<z.ZodType, Json> {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  const input = obj["input"] as Record<string, unknown> | undefined;
  return (
    typeof obj["id"] === "string" &&
    obj["id"].length > 0 &&
    typeof obj["run"] === "function" &&
    input !== undefined &&
    typeof input === "object" &&
    typeof input["safeParse"] === "function"
  );
}

/**
 * Dynamically imports a workflow module and resolves its workflow export
 * (`--export <name>`, `default`, `flow`, or `workflow`).
 */
export async function loadWorkflowModule(
  cwd: string,
  filePath: string,
  exportName?: string,
): Promise<Workflow<z.ZodType, Json>> {
  const absPath = resolve(cwd, filePath);
  if (!existsSync(absPath)) {
    throw new Error(`Flow file not found: ${absPath}`);
  }
  // The file's modification time and size version the URL: an unchanged flow stays cached, an edited one (for example
  // patched by a coding agent before `taskwright fix --retry`, or during `taskwright dev`) is loaded again. Modules the
  // flow imports are still cached by Node until the process restarts.
  const { mtimeMs, size } = statSync(absPath);
  const url = `${pathToFileURL(absPath).href}?v=${Math.trunc(mtimeMs)}-${size}`;
  const mod = (await import(url)) as Record<string, unknown>;

  if (exportName) {
    const candidate = mod[exportName];
    if (!isWorkflowLike(candidate)) {
      throw new Error(`Export "${exportName}" in ${filePath} is not a valid Taskwright workflow`);
    }
    return candidate;
  }

  for (const key of ["default", "flow", "workflow"]) {
    if (isWorkflowLike(mod[key])) {
      return mod[key];
    }
  }

  // Fallback: single exported workflow in the module.
  const found = Object.values(mod).filter(isWorkflowLike);
  if (found.length === 1 && found[0]) {
    return found[0];
  }

  throw new Error(
    `No Taskwright workflow export found in ${filePath}. Export a workflow as default, "flow", or pass --export <name>.`,
  );
}
