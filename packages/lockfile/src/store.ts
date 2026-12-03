import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { matchSelector, parseSelector } from "@taskwright/locators";
import type { UiNode } from "@taskwright/protocol";
import { extractFingerprint } from "./fingerprint.js";
import {
  LOCKFILE_VERSION,
  lockfileKey,
  lockfilePathForFlow,
  mergeLockfileOverlay,
  parseLockfile,
  serializeLockfile,
} from "./schema.js";
import type { LockfileAppStamp, LockfileFingerprint, SelectorLockfile } from "./schema.js";

export interface LoadLockfileOptions {
  /** Optional environment name for overlay merging (e.g. "staging"). */
  readonly env?: string;
}

export interface SaveLockfileOptions {
  /** Optional environment name to write as an overlay file instead of the base lockfile. */
  readonly env?: string;
}

/**
 * Loads the base lockfile for `flowPath` and merges an optional environment overlay if present.
 */
export function loadLockfile(flowPath: string, options: LoadLockfileOptions = {}): SelectorLockfile | undefined {
  const basePath = lockfilePathForFlow(flowPath);
  const base = existsSync(basePath) ? parseLockfile(readFileSync(basePath, "utf8")) : undefined;

  if (options.env) {
    const overlayPath = lockfilePathForFlow(flowPath, options.env);
    if (existsSync(overlayPath)) {
      const overlay = parseLockfile(readFileSync(overlayPath, "utf8"));
      return base ? mergeLockfileOverlay(base, overlay) : overlay;
    }
  }

  return base;
}

/**
 * Saves a lockfile deterministically next to `flowPath` and returns the written path.
 */
export function saveLockfile(flowPath: string, lockfile: SelectorLockfile, options: SaveLockfileOptions = {}): string {
  const targetPath = lockfilePathForFlow(flowPath, options.env);
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, serializeLockfile(lockfile), "utf8");
  return targetPath;
}

export interface RecordTargetInput {
  readonly root: UiNode;
  readonly ref: string;
  readonly selector: string;
  readonly driver: string;
  readonly sensitive?: boolean;
  readonly cropFile?: string;
}

export interface ResolvedLockfileTarget {
  readonly key: string;
  readonly node: UiNode;
  readonly fingerprint: LockfileFingerprint;
  readonly strategy: "selector" | "automationId";
}

export interface LockfileSessionOptions {
  readonly flowId: string;
  readonly app?: LockfileAppStamp;
  readonly initial?: SelectorLockfile;
  /** Secret masker (e.g. `kernel.masker.maskString`) applied to every recorded attribute/anchor. */
  readonly mask?: (text: string) => string;
}

export interface LockfileSession {
  record(stepName: string, targetName: string, target: RecordTargetInput): LockfileFingerprint;
  get(stepName: string, targetName: string): LockfileFingerprint | undefined;
  /** Stores a fingerprint as is, e.g. one a heal produced (PH1-T03). */
  put(stepName: string, targetName: string, fingerprint: LockfileFingerprint): void;
  resolve(stepName: string, targetName: string, root: UiNode): ResolvedLockfileTarget | undefined;
  renameKey(oldStep: string, oldTarget: string, newStep: string, newTarget: string): boolean;
  toLockfile(): SelectorLockfile;
  toJson(): string;
}

function findByRoleAndAutomationId(root: UiNode, role: UiNode["role"], automationId: string): UiNode[] {
  const matches: UiNode[] = [];
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.role === role && cur.automationId === automationId) {
      matches.push(cur);
    }
    if (cur.children) {
      for (let i = cur.children.length - 1; i >= 0; i -= 1) {
        const ch = cur.children[i];
        if (ch) stack.push(ch);
      }
    }
  }
  return matches;
}

/**
 * Creates an in-memory lockfile recording & resolution session for a flow (Phase 0: no healing).
 */
export function createLockfileSession(options: LockfileSessionOptions): LockfileSession {
  const entries = new Map<string, LockfileFingerprint>(options.initial ? Object.entries(options.initial.entries) : []);
  const app = options.app ?? options.initial?.app;

  return {
    record(stepName: string, targetName: string, target: RecordTargetInput): LockfileFingerprint {
      const key = lockfileKey(stepName, targetName);
      const fingerprint = extractFingerprint(target.root, target.ref, {
        selector: target.selector,
        driver: target.driver,
        ...(target.sensitive !== undefined ? { sensitive: target.sensitive } : {}),
        ...(options.mask !== undefined ? { mask: options.mask } : {}),
        ...(target.cropFile !== undefined ? { cropFile: target.cropFile } : {}),
      });
      entries.set(key, fingerprint);
      return fingerprint;
    },

    get(stepName: string, targetName: string): LockfileFingerprint | undefined {
      return entries.get(lockfileKey(stepName, targetName));
    },

    put(stepName: string, targetName: string, fingerprint: LockfileFingerprint): void {
      entries.set(lockfileKey(stepName, targetName), fingerprint);
    },

    resolve(stepName: string, targetName: string, root: UiNode): ResolvedLockfileTarget | undefined {
      const key = lockfileKey(stepName, targetName);
      const fingerprint = entries.get(key);
      if (!fingerprint) return undefined;

      // 1. Primary resolution: match recorded selector against current snapshot.
      const parsed = parseSelector(fingerprint.selector);
      const selectorMatches = matchSelector(root, parsed);
      if (selectorMatches.length === 1 && selectorMatches[0]) {
        return { key, node: selectorMatches[0], fingerprint, strategy: "selector" };
      }

      // 2. Exact deterministic fallback (no AI healing in Phase 0): unique role + automationId.
      if (fingerprint.automationId) {
        const idMatches = findByRoleAndAutomationId(root, fingerprint.role, fingerprint.automationId);
        if (idMatches.length === 1 && idMatches[0]) {
          return { key, node: idMatches[0], fingerprint, strategy: "automationId" };
        }
      }

      return undefined;
    },

    renameKey(oldStep: string, oldTarget: string, newStep: string, newTarget: string): boolean {
      const oldKey = lockfileKey(oldStep, oldTarget);
      const existing = entries.get(oldKey);
      if (!existing) return false;
      entries.delete(oldKey);
      entries.set(lockfileKey(newStep, newTarget), existing);
      return true;
    },

    toLockfile(): SelectorLockfile {
      return {
        lockfileVersion: LOCKFILE_VERSION,
        flowId: options.flowId,
        ...(app ? { app } : {}),
        entries: Object.fromEntries(entries.entries()),
      };
    },

    toJson(): string {
      return serializeLockfile(this.toLockfile());
    },
  };
}
