import { z } from "zod";
import { SemverSchema } from "./version.js";

/**
 * Named services and activities (ADR-006).
 *
 * A service is a named, versioned contract that any plugin can provide, replace or newly define;
 * other plugins look it up by name. An activity is a business-level step with typed input and
 * output, shipped in packs. Both are deliberately small: the core stays minimal (ADR-006 §2).
 */

/** `documents`, `web`, `legacy.sap`: lowercase segments separated by dots. */
export const ServiceNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/, "Service name must be lowercase segments separated by '.'");
export type ServiceName = z.infer<typeof ServiceNameSchema>;

export const ServiceMethodNameSchema = z
  .string()
  .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Service method name must be a valid identifier");

/** Serializable description of a provided service, exchanged in the plugin manifest. */
export const ServiceDescriptorSchema = z.object({
  name: ServiceNameSchema,
  contractVersion: SemverSchema,
  methods: z.array(ServiceMethodNameSchema).min(1),
});
export type ServiceDescriptor = z.infer<typeof ServiceDescriptorSchema>;

/** `pdf.parse`, `pdf.toMarkdown`, `sap.post-invoice`: lowercase namespace followed by dotted segments. */
export const ActivityIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]*(\.[a-z][a-zA-Z0-9-]*)+$/,
    "Activity id must have at least two lowercase segments, e.g. 'pdf.parse'",
  );
export type ActivityId = z.infer<typeof ActivityIdSchema>;

/** Serializable description of an activity, exchanged in the plugin manifest. */
export const ActivityDescriptorSchema = z.object({
  id: ActivityIdSchema,
  description: z.string().min(1),
});
export type ActivityDescriptor = z.infer<typeof ActivityDescriptorSchema>;

// ---------------------------------------------------------------------------
// In-process definitions
// ---------------------------------------------------------------------------

// Service methods are dynamically typed at the registry boundary; consumers narrow them with a type argument.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ServiceMethod = (...args: any[]) => unknown;
export type ServiceImplementation = Record<string, ServiceMethod>;

export interface ServiceDefinition<T extends ServiceImplementation = ServiceImplementation> {
  readonly descriptor: ServiceDescriptor;
  readonly implementation: T;
}

/**
 * Declares a service a plugin provides. Every own enumerable function of `implementation`
 * becomes a callable method of the service.
 */
export function defineService<T extends ServiceImplementation>(
  name: string,
  contractVersion: string,
  implementation: T,
): ServiceDefinition<T> {
  const methods = Object.keys(implementation).filter((key) => typeof implementation[key] === "function");
  const descriptor = ServiceDescriptorSchema.parse({ name, contractVersion, methods });
  return { descriptor, implementation };
}

export interface ServiceLookupOptions {
  /** Required contract version, e.g. "^1.0.0" or "1.2.0" (same major, at least this version). */
  contract?: string;
}

export interface ServiceInfo {
  readonly name: ServiceName;
  readonly contractVersion: string;
  readonly pluginId: string;
  /** Providers shadowed by an explicit replacement, most recent first. */
  readonly shadowed: readonly string[];
}

export interface ServiceLookup {
  /** Returns the active provider of `name`; throws if none is loaded or the contract does not match. */
  get<T extends ServiceImplementation = ServiceImplementation>(name: string, opts?: ServiceLookupOptions): T;
  has(name: string): boolean;
  list(): ServiceInfo[];
}

/** Observes an event; cannot change it. */
export type ObserveHandler<P = unknown> = (payload: P) => void | Promise<void>;
/** Wraps an event: call `next(payload)` to continue (optionally with a changed payload), or return without it. */
export type WrapHandler<P = unknown, R = unknown> = (payload: P, next: (payload?: P) => Promise<R>) => Promise<R>;

/** Payload of the `<service>.<method>` event dispatched for every service call. */
export interface ServiceCallEvent {
  readonly service: string;
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface ActivityContext {
  readonly services: ServiceLookup;
}

export interface ActivityDefinition<I = unknown, O = unknown> {
  readonly descriptor: ActivityDescriptor;
  readonly input: z.ZodType<I>;
  readonly output: z.ZodType<O>;
  run(input: I, ctx: ActivityContext): Promise<O> | O;
}

/** Declares a business-level activity with validated input and output (ADR-006 §4). */
export function defineActivity<I, O>(definition: {
  id: string;
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  run(input: I, ctx: ActivityContext): Promise<O> | O;
}): ActivityDefinition<I, O> {
  const descriptor = ActivityDescriptorSchema.parse({ id: definition.id, description: definition.description });
  return { descriptor, input: definition.input, output: definition.output, run: definition.run };
}

// ---------------------------------------------------------------------------
// Contract versions (no dependency: the core stays small)
// ---------------------------------------------------------------------------

function parseVersion(version: string): [number, number, number] {
  const core = version.split(/[-+]/, 1)[0] ?? version;
  const parts = core.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new Error(`Invalid version "${version}"`);
  }
  return [parts[0] as number, parts[1] as number, parts[2] as number];
}

/**
 * Whether a provided contract version satisfies a requirement. `"^1.2.0"` and `"1.2.0"` both mean:
 * same major version, at least 1.2.0 (for 0.x, the same minor version too).
 */
export function satisfiesContract(provided: string, required: string): boolean {
  const [pMajor, pMinor, pPatch] = parseVersion(provided);
  const [rMajor, rMinor, rPatch] = parseVersion(required.replace(/^\^/, ""));
  if (pMajor !== rMajor) return false;
  if (rMajor === 0 && pMinor !== rMinor) return false;
  if (pMinor !== rMinor) return pMinor > rMinor;
  if (pPatch !== rPatch) return pPatch > rPatch;
  // Same version number: a pre-release (1.0.0-rc.1) comes before the release it precedes.
  const isPrerelease = (v: string) => /^[^+]*-/.test(v);
  return !isPrerelease(provided) || isPrerelease(required);
}
