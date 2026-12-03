import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Json, Workflow } from "@taskwright/sdk";
import { EnvironmentNameSchema, SecretRefSchema } from "@taskwright/protocol";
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

/**
 * Per-environment profile in `taskwright.config.json` (ADR-007 §2.5, PH1-T25).
 * Each environment chooses its providers, secrets backend, journal, and non-secret settings.
 */
export interface EnvironmentProfile {
  /** Journal path override for this environment (e.g. `.taskwright/staging.db`). */
  readonly journal?: string;
  /** Plugins for this environment (replaces top-level `plugins` when given). */
  readonly plugins?: readonly TaskwrightPluginSpec[];
  /** Secrets backend plugin for this environment (overrides default env secrets). */
  readonly secrets?: TaskwrightPluginSpec;
  /** Non-secret settings for this environment (merged over top-level `settings`). */
  readonly settings?: Readonly<Record<string, unknown>>;
}

export interface TaskwrightConfig {
  /** The project name, recorded on every run (ADR-007 §2.4). */
  readonly name?: string;
  readonly journal?: string;
  /** The default environment for runs (`dev` when absent; `--env` overrides it). */
  readonly environment?: string;
  /** Plugins loaded into the kernel for `taskwright run` and `taskwright dev` (PH0-T24). */
  readonly plugins?: readonly TaskwrightPluginSpec[];
  /** Non-secret project settings (merged with the active environment profile's `settings`). */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Named environment profiles (`dev`, `staging`, `prod`, …) (ADR-007 §2.5, PH1-T25). */
  readonly environments?: Readonly<Record<string, EnvironmentProfile>>;
}

export interface ResolvedEnvironmentConfig {
  readonly project: string;
  readonly environment: string;
  readonly journal: string;
  readonly plugins: readonly TaskwrightPluginSpec[];
  readonly settings: Readonly<Record<string, unknown>>;
}

/**
 * Thrown when `taskwright.config.json` contains a literal secret value instead
 * of a `{ "$secret": "NAME" }` reference or a secrets plugin (Threat Model T1).
 */
export class ConfigSecretViolationError extends Error {
  constructor(
    public readonly configPath: string,
    public readonly fieldPath: string,
  ) {
    super(
      `Refusing to load ${configPath}: "${fieldPath}" appears to contain an inline secret value. ` +
        `Configuration must never hold secret values (Threat Model T1); use { "$secret": "NAME" } or a secrets plugin.`,
    );
    this.name = "ConfigSecretViolationError";
  }
}

export const DEFAULT_JOURNAL_PATH = ".taskwright/journal.db";

const INLINE_SECRET_KEY_RE =
  /(?:^|[_-])(secret|password|passwd|token|api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?key|auth[_-]?key)$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSecretRef(value: unknown): boolean {
  return SecretRefSchema.safeParse(value).success;
}

/**
 * Recursively scans config settings and plugin options to enforce Threat Model T1:
 * `taskwright.config.json` may hold `{ "$secret": "NAME" }` references, never literal secret values.
 */
function assertNoInlineSecrets(value: unknown, configPath: string, fieldPath: string): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoInlineSecrets(value[i], configPath, `${fieldPath}[${i}]`);
    }
    return;
  }
  if (!isPlainRecord(value) || isSecretRef(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${fieldPath}.${key}`;
    // Inline `options.env` maps in JSON config would hardcode secret env vars on disk.
    if (key === "env" && fieldPath.endsWith(".options") && isPlainRecord(child) && Object.keys(child).length > 0) {
      throw new ConfigSecretViolationError(configPath, childPath);
    }
    if (INLINE_SECRET_KEY_RE.test(key) && typeof child === "string" && child.trim().length > 0) {
      throw new ConfigSecretViolationError(configPath, childPath);
    }
    assertNoInlineSecrets(child, configPath, childPath);
  }
}

function validatePluginSpecSecrets(spec: TaskwrightPluginSpec, configPath: string, fieldPath: string): void {
  if (typeof spec === "string" || !isPlainRecord(spec)) return;
  if ("options" in spec && spec["options"] !== undefined) {
    assertNoInlineSecrets(spec["options"], configPath, `${fieldPath}.options`);
  }
}

function parseEnvironmentProfile(raw: unknown, configPath: string, envName: string): EnvironmentProfile {
  const parsedName = EnvironmentNameSchema.safeParse(envName);
  if (!parsedName.success) {
    throw new Error(
      `Invalid environment name "${envName}" in ${configPath}: ${parsedName.error.issues[0]?.message ?? "invalid name"}`,
    );
  }
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid environment profile "${envName}" in ${configPath}: expected a JSON object`);
  }
  const plugins = Array.isArray(raw["plugins"]) ? (raw["plugins"] as TaskwrightPluginSpec[]) : undefined;
  const secrets = raw["secrets"] as TaskwrightPluginSpec | undefined;
  const settings = isPlainRecord(raw["settings"]) ? raw["settings"] : undefined;

  if (plugins) {
    plugins.forEach((p, idx) => validatePluginSpecSecrets(p, configPath, `environments.${envName}.plugins[${idx}]`));
  }
  if (secrets !== undefined) {
    validatePluginSpecSecrets(secrets, configPath, `environments.${envName}.secrets`);
  }
  if (settings) {
    assertNoInlineSecrets(settings, configPath, `environments.${envName}.settings`);
  }

  return {
    ...(typeof raw["journal"] === "string" ? { journal: raw["journal"] } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(secrets !== undefined ? { secrets } : {}),
    ...(settings !== undefined ? { settings } : {}),
  };
}

/**
 * Reads `taskwright.config.json` from `cwd` when present, validating that no
 * inline secret values are stored in configuration (Threat Model T1).
 */
export function loadProjectConfig(cwd: string): TaskwrightConfig {
  const configPath = resolve(cwd, "taskwright.config.json");
  if (!existsSync(configPath)) {
    return {};
  }
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid taskwright.config.json at ${configPath}: expected a JSON object`);
  }
  const plugins = Array.isArray(raw["plugins"]) ? (raw["plugins"] as TaskwrightPluginSpec[]) : undefined;
  const settings = isPlainRecord(raw["settings"]) ? raw["settings"] : undefined;

  if (plugins) {
    plugins.forEach((p, idx) => validatePluginSpecSecrets(p, configPath, `plugins[${idx}]`));
  }
  if (settings) {
    assertNoInlineSecrets(settings, configPath, "settings");
  }

  let environments: Record<string, EnvironmentProfile> | undefined;
  if (raw["environments"] !== undefined) {
    if (!isPlainRecord(raw["environments"])) {
      throw new Error(
        `Invalid "environments" in ${configPath}: expected an object mapping environment names to profiles`,
      );
    }
    environments = {};
    for (const [envName, profileRaw] of Object.entries(raw["environments"])) {
      environments[envName] = parseEnvironmentProfile(profileRaw, configPath, envName);
    }
  }

  return {
    ...(typeof raw["name"] === "string" ? { name: raw["name"] } : {}),
    ...(typeof raw["journal"] === "string" ? { journal: raw["journal"] } : {}),
    ...(typeof raw["environment"] === "string" ? { environment: raw["environment"] } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(settings !== undefined ? { settings } : {}),
    ...(environments !== undefined ? { environments } : {}),
  };
}

function isDefaultEnvSecretsSpec(spec: TaskwrightPluginSpec): boolean {
  if (typeof spec === "string") return spec === "@taskwright/secrets-env";
  if ("package" in spec) return spec.package === "@taskwright/secrets-env";
  return spec.id === "secrets-env";
}

/**
 * Resolves the active environment profile (`--env`, config's `environment`, or `dev`),
 * returning its project name, environment name, journal path, plugins, and merged settings.
 */
export function resolveEnvironmentProfile(cwd: string, explicitEnv?: string): ResolvedEnvironmentConfig {
  const config = loadProjectConfig(cwd);
  const fromFolder =
    basename(resolve(cwd))
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-._]+|-+$/g, "") || "default";
  const project = config.name ?? fromFolder;
  const environment = explicitEnv ?? config.environment ?? "dev";

  const definedEnvs = config.environments;
  if (definedEnvs !== undefined && explicitEnv !== undefined && !(explicitEnv in definedEnvs)) {
    const available = Object.keys(definedEnvs).sort().join(", ") || "(none)";
    throw new Error(
      `Unknown environment "${explicitEnv}". Defined environments in taskwright.config.json: ${available}`,
    );
  }

  const profile = definedEnvs?.[environment];
  const basePlugins = profile?.plugins ?? config.plugins ?? [];
  const plugins: TaskwrightPluginSpec[] =
    profile?.secrets !== undefined
      ? [
          profile.secrets,
          ...(profile.plugins !== undefined
            ? basePlugins
            : basePlugins.filter((spec) => !isDefaultEnvSecretsSpec(spec))),
        ]
      : [...basePlugins];

  return {
    project,
    environment,
    journal: profile?.journal ?? config.journal ?? DEFAULT_JOURNAL_PATH,
    plugins,
    settings: { ...(config.settings ?? {}), ...(profile?.settings ?? {}) },
  };
}

/**
 * The project and environment recorded on runs: the config's `name` (or the folder name, made lowercase), and
 * `--env`, the config's `environment`, or `dev`.
 */
export function resolveRunScope(cwd: string, env?: string): { project: string; environment: string } {
  const resolved = resolveEnvironmentProfile(cwd, env);
  return { project: resolved.project, environment: resolved.environment };
}

/**
 * Resolves the SQLite journal path from `--db`, the active environment profile,
 * `taskwright.config.json`, or the default.
 */
export function resolveJournalPath(cwd: string, explicitDb?: string, env?: string): string {
  const resolved = resolveEnvironmentProfile(cwd, env);
  const raw = explicitDb ?? resolved.journal;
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
