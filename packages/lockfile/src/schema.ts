import { dirname, basename, join } from "node:path";
import { CanonicalRoleSchema, TargetKindSchema, TargetOsSchema, z } from "@taskwright/protocol";

export const LOCKFILE_VERSION = 1 as const;

export const LockfileAppStampSchema = z.object({
  id: z.string().min(1),
  kind: TargetKindSchema,
  url: z.string().min(1).optional(),
  appName: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  os: TargetOsSchema.optional(),
});

export type LockfileAppStamp = z.infer<typeof LockfileAppStampSchema>;

export const LockfileAttributeValueSchema = z.union([z.string(), z.number().finite(), z.boolean()]);

export type LockfileAttributeValue = z.infer<typeof LockfileAttributeValueSchema>;

/**
 * Rich, deterministic UI target fingerprint stored under `<step> / <target>` (ADR-005 §2.4).
 * Never contains timestamps, and never contains secret values or crops for sensitive fields.
 */
export const LockfileFingerprintSchema = z.object({
  selector: z.string().min(1),
  driver: z.string().min(1),
  role: CanonicalRoleSchema,
  name: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  automationId: z.string().min(1).optional(),
  attributes: z.record(z.string(), LockfileAttributeValueSchema).optional(),
  structuralPath: z.array(z.string().min(1)),
  anchors: z.array(z.string().min(1)),
  siblingIndex: z.number().int().nonnegative(),
  sensitive: z.boolean().optional(),
  cropFile: z.string().min(1).optional(),
  /**
   * The target's surroundings in the last good layout, for healing rung 2 (structural diff, PH1-T04): its ancestors
   * (nearest first) and its parent's children in order, each as `role` or `role:name`, with `*` for the target.
   * Names are masked like every other field; values are never stored.
   */
  context: z
    .object({
      ancestors: z.array(z.string().min(1)),
      siblings: z.array(z.string().min(1)),
    })
    .optional(),
});

export type LockfileFingerprint = z.infer<typeof LockfileFingerprintSchema>;

/**
 * Versioned per-flow selector lockfile (ADR-005 §2.8).
 */
export const SelectorLockfileSchema = z.object({
  lockfileVersion: z.literal(LOCKFILE_VERSION),
  flowId: z.string().min(1),
  app: LockfileAppStampSchema.optional(),
  entries: z.record(z.string(), LockfileFingerprintSchema),
});

export type SelectorLockfile = z.infer<typeof SelectorLockfileSchema>;

/**
 * Builds the canonical ADR-005 entry key: `<step name> / <target name>`.
 * Never uses line numbers or array positions.
 */
export function lockfileKey(stepName: string, targetName: string): string {
  const step = stepName.trim();
  const target = targetName.trim();
  if (!step) throw new Error("stepName must not be empty");
  if (!target) throw new Error("targetName must not be empty");
  return `${step} / ${target}`;
}

/**
 * Computes the per-flow lockfile path next to a flow file (ADR-005 §2.1 & §2.5):
 *   `invoice-entry.flow.ts` -> `invoice-entry.lock.json`
 *   `invoice-entry.flow.ts` (env="staging") -> `invoice-entry.lock.staging.json`
 */
export function lockfilePathForFlow(flowPath: string, env?: string): string {
  const dir = dirname(flowPath);
  const file = basename(flowPath);
  const stem = file.replace(/(?:\.flow)?\.(?:[cm]?[jt]sx?|py)$/i, "");
  const suffix = env && env.trim().length > 0 ? `.lock.${env.trim()}.json` : ".lock.json";
  return join(dir, `${stem}${suffix}`);
}

/**
 * Recursively sorts object keys and drops `undefined` values so serialization is
 * strictly deterministic (ADR-005 §2.3).
 */
function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Serializes a `SelectorLockfile` deterministically: sorted keys, 2-space JSON, trailing newline.
 */
export function serializeLockfile(lockfile: SelectorLockfile): string {
  const validated = SelectorLockfileSchema.parse(lockfile);
  return `${JSON.stringify(canonicalizeValue(validated), null, 2)}\n`;
}

/**
 * Parses and validates a serialized lockfile string.
 */
export function parseLockfile(raw: string): SelectorLockfile {
  const parsed = JSON.parse(raw) as unknown;
  return SelectorLockfileSchema.parse(parsed);
}

/**
 * Merges an environment-specific overlay over a base lockfile (ADR-005 §2.5).
 */
export function mergeLockfileOverlay(base: SelectorLockfile, overlay: SelectorLockfile): SelectorLockfile {
  const validBase = SelectorLockfileSchema.parse(base);
  const validOverlay = SelectorLockfileSchema.parse(overlay);
  return SelectorLockfileSchema.parse({
    lockfileVersion: LOCKFILE_VERSION,
    flowId: validOverlay.flowId || validBase.flowId,
    ...((validOverlay.app ?? validBase.app) ? { app: validOverlay.app ?? validBase.app } : {}),
    entries: {
      ...validBase.entries,
      ...validOverlay.entries,
    },
  });
}
