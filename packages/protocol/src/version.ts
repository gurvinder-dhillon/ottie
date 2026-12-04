import { z } from "zod";

export const PROTOCOL_VERSION = "0.1.0" as const;

export const PROTOCOL_SCHEMA_BASE_URL = `https://gurvinder-dhillon.github.io/ottie/schemas/v${PROTOCOL_VERSION}`;

export const SemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, "Must be a valid semantic version (e.g. 0.1.0)");

export type Semver = z.infer<typeof SemverSchema>;
