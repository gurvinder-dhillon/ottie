import { z } from "zod";
import type { ActionRequest, ActionResult } from "./actions.js";
import { ParsedSelectorSchema, RectSchema, TargetDescriptorSchema, UiNodeSchema } from "./ui.js";
import type { ParsedSelector, Rect, TargetDescriptor, UiNode } from "./ui.js";

export const DriverCapabilitiesSchema = z.object({
  backgroundActions: z.boolean(),
  skeletonDrill: z.boolean(),
  nativeQueryPushdown: z.boolean(),
  screenshots: z.boolean(),
  /**
   * `captureScreenshot(…, { redactSensitive: true })` hides every field the driver typed a secret into (Threat Model
   * T1). Traces only take screenshots of a target a secret was typed into when its driver declares this (PH1-T09).
   */
  redactedScreenshots: z.boolean().optional(),
});

/** Options for `captureScreenshot`. */
export const ScreenshotOptionsSchema = z.object({
  /** Hide fields that received a secret. Only honoured by drivers declaring `redactedScreenshots`. */
  redactSensitive: z.boolean().optional(),
});

export type ScreenshotOptions = z.infer<typeof ScreenshotOptionsSchema>;

export type DriverCapabilities = z.infer<typeof DriverCapabilitiesSchema>;

export const DesktopSurfaceSchema = z.enum(["window", "sheet", "popover", "menu", "menubar", "alert"]);

export type DesktopSurface = z.infer<typeof DesktopSurfaceSchema>;

export const SnapshotOptionsSchema = z.object({
  skeleton: z.boolean().optional(),
  rootRef: z.string().min(1).optional(),
  maxDepth: z.number().int().nonnegative().optional(),
  /** Desktop surface to snapshot (default: `"window"`). Secondary surfaces (`sheet`, `popover`, `menu`, `menubar`, `alert`) target app-level surfaces. */
  surface: DesktopSurfaceSchema.optional(),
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

export const WaitForStateSchema = z.enum(["visible", "hidden", "attached", "detached"]);

export type WaitForState = z.infer<typeof WaitForStateSchema>;

export interface DriverWaitForOptions {
  /** Element state to wait for (default: `"visible"`). */
  readonly state?: WaitForState;
  /** Substring or RegExp the element's text must match. */
  readonly hasText?: string | RegExp;
  /** Timeout budget in milliseconds. */
  readonly timeoutMs?: number;
}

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
  /**
   * Waits natively for a selector's state/text (for example through Playwright's `locator.waitFor` and
   * `filter({ hasText })`) when the driver reports `nativeQueryPushdown`. Returning `false` means "this
   * selector cannot be pushed down": the locator engine then polls snapshots instead.
   */
  waitFor?(targetId: string, parsedSelector: ParsedSelector, opts?: DriverWaitForOptions): Promise<boolean>;
  perform(targetId: string, ref: string, action: ActionRequest): Promise<ActionResult>;
  captureScreenshot?(targetId: string, region?: Rect, options?: ScreenshotOptions): Promise<Uint8Array>;
  dispose?(): Promise<void> | void;
}

export { ParsedSelectorSchema, RectSchema, TargetDescriptorSchema };
