// SPDX-License-Identifier: Apache-2.0
// Project configuration and environment profiles (`ottie.config.json`, PH0-T24, PH1-T25, ADR-007 §2.5).
// Shared by `@ottie-ai/sdk` (`createLocalRuntime`) and `ottie` (`ottie run` / `dev`).

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { EnvironmentNameSchema, SecretRefSchema } from "@ottie-ai/protocol";
import type { PluginConfigEntry } from "@ottie-ai/protocol";

export interface PackagePluginConfigEntry {
  readonly package: string;
  readonly checksum?: string;
  readonly options?: Record<string, unknown>;
}

/**
 * A plugin entry in `ottie.config.json`:
 * - shorthand npm/workspace package name (e.g. `"@ottie-ai/provider-playwright"`),
 * - package object with optional checksum and options, or
 * - full ADR-003 `PluginConfigEntry` (in-process or stdio, pinned by version and SHA-256 checksum).
 */
export type OttiePluginSpec = string | PackagePluginConfigEntry | PluginConfigEntry;

/**
 * Per-environment profile in `ottie.config.json` (ADR-007 §2.5, PH1-T25).
 * Each environment chooses its providers, secrets backend, journal, and non-secret settings.
 */
export interface EnvironmentProfile {
  /** Journal path override for this environment (e.g. `.ottie/staging.db`). */
  readonly journal?: string;
  /** Plugins for this environment (replaces top-level `plugins` when given). */
  readonly plugins?: readonly OttiePluginSpec[];
  /** Secrets backend plugin for this environment (overrides default env secrets). */
  readonly secrets?: OttiePluginSpec;
  /** Non-secret settings for this environment (merged over top-level `settings`). */
  readonly settings?: Readonly<Record<string, unknown>>;
}

/**
 * The authoring allow-list (Threat Model T2): what `ottie snapshot` and `ottie try` may open, and what the MCP server
 * allows on top of its `--allow-origin` / `--allow-app` flags (#225). Default-deny: absent, nothing.
 */
export interface AuthoringConfig {
  /** Web origins the authoring tools may open, `http` or `https` (`https://portal.example.com`). */
  readonly allowOrigins?: readonly string[];
  /** Desktop apps they may launch, by name, bundle id, program or AppUserModelID. */
  readonly allowApps?: readonly string[];
}

export interface OttieConfig {
  /** The project name, recorded on every run (ADR-007 §2.4). */
  readonly name?: string;
  readonly journal?: string;
  /** The default environment for runs (`dev` when absent; `--env` or `environment` option overrides it). */
  readonly environment?: string;
  /** Plugins loaded into the kernel for `createLocalRuntime`, `ottie run` and `ottie dev` (PH0-T24). */
  readonly plugins?: readonly OttiePluginSpec[];
  /** Non-secret project settings (merged with the active environment profile's `settings`). */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Named environment profiles (`dev`, `staging`, `prod`, …) (ADR-007 §2.5, PH1-T25). */
  readonly environments?: Readonly<Record<string, EnvironmentProfile>>;
  /** The authoring allow-list for `ottie snapshot`, `ottie try` and the MCP server (#225). */
  readonly authoring?: AuthoringConfig;
}

export interface ResolvedEnvironmentConfig {
  readonly project: string;
  readonly environment: string;
  readonly journal: string;
  readonly plugins: readonly OttiePluginSpec[];
  readonly settings: Readonly<Record<string, unknown>>;
}

/**
 * Thrown when `ottie.config.json` contains a literal secret value instead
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

export const DEFAULT_JOURNAL_PATH = ".ottie/journal.db";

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
 * `ottie.config.json` may hold `{ "$secret": "NAME" }` references, never literal secret values.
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
    if (key === "env" && fieldPath.endsWith(".options") && isPlainRecord(child) && Object.keys(child).length > 0) {
      throw new ConfigSecretViolationError(configPath, childPath);
    }
    if (INLINE_SECRET_KEY_RE.test(key) && typeof child === "string" && child.trim().length > 0) {
      throw new ConfigSecretViolationError(configPath, childPath);
    }
    assertNoInlineSecrets(child, configPath, childPath);
  }
}

function validatePluginSpecSecrets(spec: OttiePluginSpec, configPath: string, fieldPath: string): void {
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
  const plugins = Array.isArray(raw["plugins"]) ? (raw["plugins"] as OttiePluginSpec[]) : undefined;
  const secrets = raw["secrets"] as OttiePluginSpec | undefined;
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
 * Reads `ottie.config.json` from `cwd` when present, validating that no
 * inline secret values are stored in configuration (Threat Model T1).
 */
export function loadProjectConfig(cwd: string): OttieConfig {
  const configPath = resolve(cwd, "ottie.config.json");
  if (!existsSync(configPath)) {
    return {};
  }
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid ottie.config.json at ${configPath}: expected a JSON object`);
  }
  const plugins = Array.isArray(raw["plugins"]) ? (raw["plugins"] as OttiePluginSpec[]) : undefined;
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

  const authoring = parseAuthoring(raw["authoring"], configPath);

  return {
    ...(typeof raw["name"] === "string" ? { name: raw["name"] } : {}),
    ...(typeof raw["journal"] === "string" ? { journal: raw["journal"] } : {}),
    ...(typeof raw["environment"] === "string" ? { environment: raw["environment"] } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(settings !== undefined ? { settings } : {}),
    ...(environments !== undefined ? { environments } : {}),
    ...(authoring !== undefined ? { authoring } : {}),
  };
}

function parseAuthoring(raw: unknown, configPath: string): AuthoringConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid "authoring" in ${configPath}: expected an object with "allowOrigins" and "allowApps"`);
  }
  const list = (key: "allowOrigins" | "allowApps"): string[] | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v.trim().length > 0)) {
      throw new Error(`Invalid "authoring.${key}" in ${configPath}: expected an array of non-empty strings`);
    }
    return value as string[];
  };
  const allowOrigins = list("allowOrigins");
  const allowApps = list("allowApps");
  return {
    ...(allowOrigins !== undefined ? { allowOrigins } : {}),
    ...(allowApps !== undefined ? { allowApps } : {}),
  };
}

function isDefaultEnvSecretsSpec(spec: OttiePluginSpec): boolean {
  if (typeof spec === "string") return spec === "@ottie-ai/secrets-env";
  if ("package" in spec) return spec.package === "@ottie-ai/secrets-env";
  return spec.id === "secrets-env";
}

/**
 * Resolves the active environment profile (`explicitEnv`, config's `environment`, or `dev`),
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
    throw new Error(`Unknown environment "${explicitEnv}". Defined environments in ottie.config.json: ${available}`);
  }

  const profile = definedEnvs?.[environment];
  const basePlugins = profile?.plugins ?? config.plugins ?? [];
  const plugins: OttiePluginSpec[] =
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
 * `env`, the config's `environment`, or `dev`.
 */
export function resolveRunScope(
  cwd: string,
  env?: string,
): { project: string; environment: string; modelCallBudget?: number } {
  const resolved = resolveEnvironmentProfile(cwd, env);
  const budget = modelCallBudgetSetting(resolved.settings);
  return {
    project: resolved.project,
    environment: resolved.environment,
    ...(budget !== undefined ? { modelCallBudget: budget } : {}),
  };
}

/**
 * The `modelCallBudget` setting (PH1-T17): at most this many model calls per run. It is a setting, so an environment
 * profile can lower it (for example `0` in `prod`, so no AI step runs there).
 */
export function modelCallBudgetSetting(settings: Readonly<Record<string, unknown>>): number | undefined {
  const value = settings["modelCallBudget"];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`settings.modelCallBudget must be a whole number, 0 or more (got ${JSON.stringify(value)})`);
  }
  return value;
}

/**
 * Resolves the SQLite journal path from `explicitDb`, the active environment profile,
 * `ottie.config.json`, or the default, creating parent directories if needed.
 */
export function resolveJournalPath(cwd: string, explicitDb?: string, env?: string): string {
  const resolved = resolveEnvironmentProfile(cwd, env);
  const raw = explicitDb ?? resolved.journal;
  const full = resolve(cwd, raw);
  mkdirSync(dirname(full), { recursive: true });
  return full;
}
