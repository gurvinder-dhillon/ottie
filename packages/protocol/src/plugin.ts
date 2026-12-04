import { z } from "zod";
import type { ActionRequest, ActionResult } from "./actions.js";
import { DriverProviderDescriptorSchema } from "./driver.js";
import type { DriverProvider } from "./driver.js";
import type { ParsedSelector } from "./ui.js";
import { ActivityDescriptorSchema, ServiceDescriptorSchema, ServiceNameSchema } from "./services.js";
import type { ActivityDefinition, ObserveHandler, ServiceDefinition, ServiceLookup, WrapHandler } from "./services.js";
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
  services: z.array(ServiceDescriptorSchema).optional(),
  activities: z.array(ActivityDescriptorSchema).optional(),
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
  /** Services this plugin deliberately takes over from an already loaded provider (ADR-006). */
  replaces: z.array(ServiceNameSchema).optional(),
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

export interface PluginActionDispatchEvent extends PluginActionEvent {
  readonly runId: string;
  readonly stepId?: string;
}

export const ACTION_PERFORM_EVENT = "action.perform";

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
  /** Look up services lazily, when they are used: providers may load after this plugin. */
  readonly services: ServiceLookup;
  /** Observe an event (e.g. "documents.parse"); removed automatically when the plugin unloads. */
  on<P = unknown>(event: string, handler: ObserveHandler<P>): void;
  /** Wrap an event: call next() to continue; removed automatically when the plugin unloads. */
  wrap<P = unknown, R = unknown>(event: string, handler: WrapHandler<P, R>): void;
}

export interface PluginProvides {
  driver?: DriverProvider;
  hooks?: PluginHooks;
  tools?: PluginToolDescriptor[];
  secrets?: SecretStoreProvider;
  services?: ServiceDefinition[];
  // Activities are heterogeneous in their input and output types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  activities?: ActivityDefinition<any, any>[];
}

export interface PluginDefinition {
  id: PluginId;
  version?: string;
  protocolVersion?: string;
  host?: PluginHostMode;
  provides: PluginProvides;
  replaces?: string[];
  setup?(ctx: PluginSetupContext): Promise<void> | void;
}

export interface DefinedPlugin extends PluginDefinition {
  readonly manifest: PluginManifest;
}

/**
 * Context passed to a plugin package's `createPlugin(context)` factory when
 * loaded from `taskwright.config.json` (ADR-003, ADR-006).
 */
export interface PluginFactoryContext<TOptions = Record<string, unknown>> {
  /**
   * Driver-facing secret resolver bound to the kernel's active `"secrets"`
   * service and masker (Threat Model T1). Resolves secrets lazily at the
   * moment of typing and registers every resolved value with the masker.
   */
  readonly secretResolver: SecretStoreProvider;
  /** Plugin-specific configuration options from `taskwright.config.json`. */
  readonly options: Readonly<TOptions>;
}

/**
 * Standard factory export (`export function createPlugin(context)`) for
 * configured Taskwright plugin packages.
 */
export type PluginFactory<TOptions = Record<string, unknown>> = (
  context: PluginFactoryContext<TOptions>,
) => DefinedPlugin | Promise<DefinedPlugin>;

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
      ...(definition.provides.services !== undefined && definition.provides.services.length > 0
        ? { services: definition.provides.services.map((service) => service.descriptor) }
        : {}),
      ...(definition.provides.activities !== undefined && definition.provides.activities.length > 0
        ? { activities: definition.provides.activities.map((activity) => activity.descriptor) }
        : {}),
    },
    ...(definition.replaces !== undefined && definition.replaces.length > 0 ? { replaces: definition.replaces } : {}),
  });

  return {
    ...definition,
    manifest,
  };
}
