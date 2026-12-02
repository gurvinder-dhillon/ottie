import type { ActionRequest, DriverProvider, TargetDescriptor, UiNode } from "@taskwright/protocol";

export interface TckFillCase {
  /** Finds a fillable node ref in the snapshot tree. */
  findRef(root: UiNode): string | undefined;
  /** Value to fill into the node. */
  value: string;
}

export interface TckStaleRefCase {
  /** Finds a ref in the first snapshot that will become stale after `invalidate()`. */
  findTargetRef(root: UiNode): string | undefined;
  /** Mutates the target so refs from the previous snapshot are invalidated. */
  invalidate(provider: DriverProvider, targetId: string, root: UiNode): Promise<void>;
  /** Action to attempt with the invalidated ref (default: `{ kind: "click" }`). */
  action?: ActionRequest;
}

export interface TckSession {
  readonly provider: DriverProvider;
  readonly target: TargetDescriptor;
  /** Optional target this driver must NOT claim (`canHandle` must return 0). */
  readonly unhandledTarget?: TargetDescriptor;
  /** Optional fillable element check. */
  readonly fillCase?: TckFillCase;
  /** Optional real stale-ref transition check. */
  readonly staleRefCase?: TckStaleRefCase;
  /** Hard timeout budget in ms for individual TCK operations (default: 5000). */
  readonly timeoutBudgetMs?: number;
  /** Optional callback returning OS PIDs spawned by this session for leak checks. */
  readonly trackedPids?: () => number[];
  /** Tears down the provider and any fixture resources. */
  cleanup(): Promise<void>;
}

export interface TckAdapter {
  /** Human-readable provider label for reports. */
  readonly name: string;
  /** Host mode under test. */
  readonly host: "in-process" | "stdio";
  /** Creates a fresh provider + fixture session for a TCK check. */
  setup(): Promise<TckSession>;
}

export interface TckCheckResult {
  readonly id: string;
  readonly title: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly error?: string;
}

export interface TckReport {
  readonly adapter: string;
  readonly host: "in-process" | "stdio";
  readonly passed: boolean;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly totalDurationMs: number;
  readonly checks: readonly TckCheckResult[];
}
