import { z } from "zod";

// Run identity (ADR-007 §2.4, PH0-T23): who and what a run belongs to, carried on every run and event, so that
// reports, RBAC, audit and dashboards can filter on it. Every field is short, plain text and never a secret.

/** Lowercase names such as `acme-finance`, `prod` or `eu.staging`. */
export const IdentityNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "use lowercase letters, digits, '.', '_' and '-'");

/** A run's project; one project usually maps to one repository of flows. */
export const ProjectNameSchema = IdentityNameSchema;

/** Where a run executes, e.g. `dev`, `staging` or `prod` (environment profiles: PH1-T25). */
export const EnvironmentNameSchema = IdentityNameSchema;

/**
 * What started the run. `kind` is open, like the service catalogue (ADR-006); the built-in kinds are
 * `cli`, `sdk`, `schedule`, `webhook`, `queue`, `flow`, `manual` and `test`.
 */
export const RunTriggerSchema = z.object({
  kind: IdentityNameSchema,
  /** e.g. a schedule name, a webhook delivery id or a parent run id. */
  id: z.string().min(1).max(200).optional(),
});

export const RunIdentitySchema = z.object({
  project: ProjectNameSchema,
  environment: EnvironmentNameSchema,
  flow: z.object({
    id: z.string().min(1).max(200),
    version: z.string().min(1).max(64),
  }),
  trigger: RunTriggerSchema,
  worker: z.object({
    id: z.string().min(1).max(200),
    host: z.string().min(1).max(255),
  }),
});

export type RunTrigger = z.infer<typeof RunTriggerSchema>;
export type RunIdentity = z.infer<typeof RunIdentitySchema>;

/** Run ids: `run_` + a sortable timestamp + 80 random bits, unique across machines without coordination. */
export const RunIdSchema = z.string().min(1).max(200);

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out;
}

/**
 * A new run id: `run_` + 10 characters of millisecond time (so ids sort by creation) + 16 random characters (80 bits).
 * The same shape as a ULID, in lowercase.
 */
export function newRunId(now: number = Date.now()): string {
  let time = "";
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  return `run_${time}${base32(globalThis.crypto.getRandomValues(new Uint8Array(10)))}`;
}
