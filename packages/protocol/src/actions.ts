import { z } from "zod";

export const KeyModifierSchema = z.enum(["alt", "control", "meta", "shift"]);

export type KeyModifier = z.infer<typeof KeyModifierSchema>;

export const MouseButtonSchema = z.enum(["left", "right", "middle"]);

export type MouseButton = z.infer<typeof MouseButtonSchema>;

/**
 * Opaque reference to a secret resolved only inside the driver at injection
 * time (Threat Model T1). Raw secret values must never appear in protocol
 * messages, logs, traces, or lockfiles.
 */
export const SecretRefSchema = z
  .object({
    $secret: z.string().min(1),
  })
  .strict();

export type SecretRef = z.infer<typeof SecretRefSchema>;

export const TextOrSecretSchema = z.union([z.string(), SecretRefSchema]);

export type TextOrSecret = z.infer<typeof TextOrSecretSchema>;

export const ActionRequestSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("click"),
      button: MouseButtonSchema.optional(),
      clickCount: z.number().int().min(1).max(3).optional(),
      modifiers: z.array(KeyModifierSchema).optional(),
    })
    .meta({ title: "ClickAction" }),
  z
    .object({
      kind: z.literal("fill"),
      value: TextOrSecretSchema,
      clear: z.boolean().optional(),
    })
    .meta({ title: "FillAction" }),
  z
    .object({
      kind: z.literal("type"),
      text: TextOrSecretSchema,
      delayMs: z.number().finite().nonnegative().optional(),
    })
    .meta({ title: "TypeAction" }),
  z
    .object({
      kind: z.literal("press"),
      key: z.string().min(1),
      modifiers: z.array(KeyModifierSchema).optional(),
    })
    .meta({ title: "PressAction" }),
  z
    .object({
      kind: z.literal("select"),
      value: z.string(),
    })
    .meta({ title: "SelectAction" }),
  z
    .object({
      kind: z.literal("check"),
      checked: z.boolean(),
    })
    .meta({ title: "CheckAction" }),
  z
    .object({
      kind: z.literal("hover"),
    })
    .meta({ title: "HoverAction" }),
  z
    .object({
      kind: z.literal("focus"),
    })
    .meta({ title: "FocusAction" }),
  z
    .object({
      kind: z.literal("scroll"),
      deltaX: z.number().finite().optional(),
      deltaY: z.number().finite().optional(),
    })
    .meta({ title: "ScrollAction" }),
  z
    .object({
      kind: z.literal("read"),
      property: z.enum(["text", "value", "name", "checked"]).optional(),
    })
    .meta({ title: "ReadAction" }),
  z
    .object({
      kind: z.literal("custom"),
      name: z.string().min(1),
      args: z.record(z.string(), z.unknown()).optional(),
    })
    .meta({ title: "CustomAction" }),
]);

export type ActionRequest = z.infer<typeof ActionRequestSchema>;

export const ActionErrorCodeSchema = z.enum([
  "STALE_REF",
  "TARGET_NOT_FOUND",
  "ELEMENT_NOT_ACTIONABLE",
  "TIMEOUT",
  "UNSUPPORTED_ACTION",
  "SECRET_RESOLUTION_FAILED",
  "PERMISSION_DENIED",
  "INTERNAL_ERROR",
]);

export type ActionErrorCode = z.infer<typeof ActionErrorCodeSchema>;

export const ActionErrorSchema = z.object({
  code: ActionErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ActionError = z.infer<typeof ActionErrorSchema>;

export const ActionResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    value: z.unknown().optional(),
    durationMs: z.number().finite().nonnegative().optional(),
  }),
  z.object({
    ok: z.literal(false),
    error: ActionErrorSchema,
    durationMs: z.number().finite().nonnegative().optional(),
  }),
]);

export type ActionResult = z.infer<typeof ActionResultSchema>;
