import { z } from "zod";
import type { ActionRequest, ActionResult } from "./actions.js";
import { DriverProviderDescriptorSchema } from "./driver.js";
import type { DriverProvider } from "./driver.js";
import type { ParsedSelector } from "./ui.js";
import { PROTOCOL_VERSION, SemverSchema } from "./version.js";

export const PluginIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "Plugin id must be lowercase alphanumeric with '.', '_' or '-'");

export type PluginId = z.infer<typeof PluginIdSchema>;

export const PluginHostModeSchema = z.enum(["in-process", "stdio"]);

export type PluginHostMode = z.infer<typeof PluginHostModeSchema>;

export const HookNameSchema = z.enum(["beforeAction", "afterAction", "onTargetNotFound"]);

export type HookName = z.infer<typeof HookNameSchema>;

export const PluginToolDescriptorSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
});

export type PluginToolDescriptor = z.infer<typeof PluginToolDescriptorSchema>;

export const PluginProvidesManifestSchema = z.object({
  driver: DriverProviderDescriptorSchema.optional(),
  hooks: z.array(HookNameSchema).optional(),
  tools: z.array(PluginToolDescriptorSchema).optional(),
  secrets: z.boolean().optional(),
  executor: z.boolean().optional(),
});

export type PluginProvidesManifest = z.infer<typeof PluginProvidesManifestSchema>;

/**
 * Serializable plugin manifest declared by `definePlugin` and exchanged
 * during the `plugin/handshake` RPC call (ADR-003).
 */
export const PluginManifestSchema = z.object({
  id: PluginIdSchema,
  version: SemverSchema,
  protocolVersion: SemverSchema,
  host: PluginHostModeSchema.optional(),
  provides: PluginProvidesManifestSchema,
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/**
 * Configuration entry for loading a plugin (Threat Model T4: explicit
 * entries pinned by version and checksum).
 */
export const PluginConfigEntrySchema = z.object({
  id: PluginIdSchema,
  version: SemverSchema,
  checksum: z.string().regex(/^sha256:[0-9a-f]{64}$/, "Checksum must be formatted as sha256:<64 hex chars>"),
  host: PluginHostModeSchema,
  entry: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

export type PluginConfigEntry = z.infer<typeof PluginConfigEntrySchema>;

export interface PluginHookContext {
  readonly runId: string;
  readonly stepId?: string;
  readonly targetId: string;
}

export interface PluginActionEvent {
  readonly targetId: string;
  readonly ref: string;
  readonly targetName?: string;
  readonly action: ActionRequest;
}

export interface PluginHooks {
  beforeAction?(ctx: PluginHookContext, event: PluginActionEvent): Promise<void> | void;
  afterAction?(ctx: PluginHookContext, event: PluginActionEvent, result: ActionResult): Promise<void> | void;
  onTargetNotFound?(ctx: PluginHookContext, selector: ParsedSelector): Promise<void> | void;
}

export interface SecretStoreProvider {
  resolve(name: string): Promise<string>;
}

export interface PluginSetupContext {
  defer(resource: AsyncDisposable | Disposable | (() => Promise<void> | void)): void;
}

export interface PluginProvides {
  driver?: DriverProvider;
  hooks?: PluginHooks;
  tools?: PluginToolDescriptor[];
  secrets?: SecretStoreProvider;
}

export interface PluginDefinition {
  id: PluginId;
  version?: string;
  protocolVersion?: string;
  host?: PluginHostMode;
  provides: PluginProvides;
  setup?(ctx: PluginSetupContext): Promise<void> | void;
}

export interface DefinedPlugin extends PluginDefinition {
  readonly manifest: PluginManifest;
}

/**
 * Declares a Taskwright plugin conforming to ADR-003 and validates its
 * serializable manifest immediately.
 */
export function definePlugin(definition: PluginDefinition): DefinedPlugin {
  const hookNames = definition.provides.hooks
    ? (Object.keys(definition.provides.hooks).filter((key) => HookNameSchema.safeParse(key).success) as HookName[])
    : undefined;

  const manifest = PluginManifestSchema.parse({
    id: definition.id,
    version: definition.version ?? "0.0.0",
    protocolVersion: definition.protocolVersion ?? PROTOCOL_VERSION,
    ...(definition.host !== undefined ? { host: definition.host } : {}),
    provides: {
      ...(definition.provides.driver !== undefined
        ? {
            driver: {
              id: definition.provides.driver.id,
              capabilities: definition.provides.driver.capabilities,
            },
          }
        : {}),
      ...(hookNames !== undefined && hookNames.length > 0 ? { hooks: hookNames } : {}),
      ...(definition.provides.tools !== undefined && definition.provides.tools.length > 0
        ? { tools: definition.provides.tools }
        : {}),
      ...(definition.provides.secrets !== undefined ? { secrets: true } : {}),
    },
  });

  return {
    ...definition,
    manifest,
  };
}
