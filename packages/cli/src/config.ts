// SPDX-License-Identifier: Apache-2.0
// Re-exports project config and environment profile resolution from `@taskwright/sdk` (single loader, PH1-T42),
// plus CLI-specific workflow module loading.

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Json, Workflow, z } from "@taskwright/sdk";

export {
  ConfigSecretViolationError,
  DEFAULT_JOURNAL_PATH,
  loadProjectConfig,
  modelCallBudgetSetting,
  resolveEnvironmentProfile,
  resolveJournalPath,
  resolveRunScope,
} from "@taskwright/sdk";
export type {
  EnvironmentProfile,
  PackagePluginConfigEntry,
  ResolvedEnvironmentConfig,
  TaskwrightConfig,
  TaskwrightPluginSpec,
} from "@taskwright/sdk";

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
