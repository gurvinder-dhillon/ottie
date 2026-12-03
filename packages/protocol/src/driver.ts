import { z } from "zod";
import type { ActionRequest, ActionResult } from "./actions.js";
import { ParsedSelectorSchema, RectSchema, TargetDescriptorSchema, UiNodeSchema } from "./ui.js";
import type { ParsedSelector, Rect, TargetDescriptor, UiNode } from "./ui.js";

export const DriverCapabilitiesSchema = z.object({
  backgroundActions: z.boolean(),
  skeletonDrill: z.boolean(),
  nativeQueryPushdown: z.boolean(),
  screenshots: z.boolean(),
});

export type DriverCapabilities = z.infer<typeof DriverCapabilitiesSchema>;

export const SnapshotOptionsSchema = z.object({
  skeleton: z.boolean().optional(),
  rootRef: z.string().min(1).optional(),
  maxDepth: z.number().int().nonnegative().optional(),
});

export type SnapshotOptions = z.infer<typeof SnapshotOptionsSchema>;

export const SnapshotResultSchema = z.object({
  snapshotId: z.string().min(1),
  root: UiNodeSchema,
});

export type SnapshotResult = z.infer<typeof SnapshotResultSchema>;

/**
 * Serializable descriptor of a DriverProvider (metadata + capabilities)
 * exchanged in plugin manifests and JSON-RPC handshakes.
 */
export const DriverProviderDescriptorSchema = z.object({
  id: z.string().min(1),
  capabilities: DriverCapabilitiesSchema,
});

export type DriverProviderDescriptor = z.infer<typeof DriverProviderDescriptorSchema>;

export const CanHandleScoreSchema = z.number().int().min(0).max(100);

export type CanHandleScore = z.infer<typeof CanHandleScoreSchema>;

/**
 * Runtime contract implemented by every Taskwright driver plugin
 * (Playwright, agent-desktop, Java JAB, Vision, or community plugins).
 */
export interface DriverProvider {
  readonly id: string;
  readonly capabilities: DriverCapabilities;

  canHandle(target: TargetDescriptor): number | Promise<number>;
  listTargets(): Promise<TargetDescriptor[]>;
  snapshot(targetId: string, opts?: SnapshotOptions): Promise<SnapshotResult>;
  /**
   * Resolves a selector natively (for example through Playwright's locators) when the driver reports
   * `nativeQueryPushdown`. Returning `undefined` means "this selector cannot be pushed down": the locator engine
   * then matches it against a snapshot instead.
   */
  query?(targetId: string, parsedSelector: ParsedSelector): Promise<UiNode[] | undefined>;
  perform(targetId: string, ref: string, action: ActionRequest): Promise<ActionResult>;
  captureScreenshot?(targetId: string, region?: Rect): Promise<Uint8Array>;
  dispose?(): Promise<void> | void;
}

export { ParsedSelectorSchema, RectSchema, TargetDescriptorSchema };
