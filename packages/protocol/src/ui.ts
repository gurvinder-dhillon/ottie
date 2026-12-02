import { z } from "zod";

export const CanonicalRoleSchema = z.enum([
  "window",
  "dialog",
  "button",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "menu",
  "menuitem",
  "tab",
  "table",
  "row",
  "cell",
  "link",
  "text",
  "image",
  "tree",
  "treeitem",
  "toolbar",
  "custom",
]);

export type CanonicalRole = z.infer<typeof CanonicalRoleSchema>;

export const RectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().nonnegative(),
  h: z.number().finite().nonnegative(),
});

export type Rect = z.infer<typeof RectSchema>;

export const UiNodeStatesSchema = z.object({
  enabled: z.boolean(),
  visible: z.boolean(),
  focused: z.boolean(),
  checked: z.boolean().optional(),
});

export type UiNodeStates = z.infer<typeof UiNodeStatesSchema>;

export const UiNodeSchema = z.object({
  ref: z.string().min(1),
  role: CanonicalRoleSchema,
  name: z.string().optional(),
  value: z.string().optional(),
  automationId: z.string().optional(),
  bounds: RectSchema.optional(),
  states: UiNodeStatesSchema,
  hasChildren: z.boolean(),
  get children(): z.ZodOptional<z.ZodArray<typeof UiNodeSchema>> {
    return z.array(UiNodeSchema).optional();
  },
  nativeAttrs: z.record(z.string(), z.unknown()).optional(),
});

export type UiNode = z.infer<typeof UiNodeSchema>;

export const TargetKindSchema = z.enum(["web", "electron", "desktop", "vision", "custom"]);

export type TargetKind = z.infer<typeof TargetKindSchema>;

export const TargetOsSchema = z.enum(["macos", "windows", "linux"]);

export type TargetOs = z.infer<typeof TargetOsSchema>;

export const TargetDescriptorSchema = z.object({
  id: z.string().min(1),
  kind: TargetKindSchema,
  title: z.string().optional(),
  url: z.string().optional(),
  appName: z.string().optional(),
  windowClass: z.string().optional(),
  pid: z.number().int().nonnegative().optional(),
  os: TargetOsSchema.optional(),
  nativeAttrs: z.record(z.string(), z.unknown()).optional(),
});

export type TargetDescriptor = z.infer<typeof TargetDescriptorSchema>;

export const SelectorSegmentSchema = z.object({
  role: CanonicalRoleSchema.optional(),
  name: z.string().optional(),
  nameExact: z.boolean().optional(),
  text: z.string().optional(),
  textExact: z.boolean().optional(),
  automationId: z.string().optional(),
  nth: z.number().int().nonnegative().optional(),
});

export type SelectorSegment = z.infer<typeof SelectorSegmentSchema>;

export const ParsedSelectorSchema = z.object({
  raw: z.string().min(1),
  segments: z.array(SelectorSegmentSchema).min(1),
});

export type ParsedSelector = z.infer<typeof ParsedSelectorSchema>;
