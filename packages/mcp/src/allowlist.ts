import type { TargetDescriptor } from "@ottie-ai/protocol";

export interface TargetAllowListOptions {
  /** Allowed web origins (e.g. `http://127.0.0.1:4100` or `https://portal.example`). */
  readonly allowedOrigins?: readonly string[];
  /** Explicitly allowed target IDs for this session. */
  readonly allowedTargetIds?: readonly string[];
  /** Allowed desktop application names or bundle IDs (used for desktop targets). */
  readonly allowedApps?: readonly string[];
}

export class TargetNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TargetNotAllowedError";
  }
}

function normaliseOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TargetNotAllowedError(`Unsupported URL protocol "${url.protocol}" (only http/https are allowed)`);
  }
  return url.origin.toLowerCase();
}

/**
 * Enforces Threat Model T2: MCP authoring tools may only observe or act on targets
 * explicitly allow-listed by the developer for this session. Default-deny.
 */
export class TargetAllowList {
  private readonly origins = new Set<string>();
  private readonly targetIds = new Set<string>();
  private readonly apps = new Set<string>();

  constructor(options: TargetAllowListOptions = {}) {
    for (const origin of options.allowedOrigins ?? []) {
      this.origins.add(normaliseOrigin(origin));
    }
    for (const id of options.allowedTargetIds ?? []) {
      if (id.trim().length > 0) this.targetIds.add(id.trim());
    }
    for (const app of options.allowedApps ?? []) {
      if (app.trim().length > 0) this.apps.add(app.trim().toLowerCase());
    }
  }

  allowTargetId(targetId: string): void {
    if (targetId.trim().length > 0) {
      this.targetIds.add(targetId.trim());
    }
  }

  isUrlAllowed(rawUrl: string): boolean {
    try {
      const origin = normaliseOrigin(rawUrl);
      return this.origins.has(origin);
    } catch {
      return false;
    }
  }

  assertUrlAllowed(rawUrl: string): void {
    const origin = normaliseOrigin(rawUrl);
    if (!this.origins.has(origin)) {
      throw new TargetNotAllowedError(
        `Origin "${origin}" is not in the MCP session allow-list (Threat Model T2). ` +
          `Allow it explicitly via --allow-origin or allowedOrigins. ` +
          `Ask the user before adding it to the server's args; the server reads the list when it starts (#222).`,
      );
    }
  }

  isAppAllowed(app: string): boolean {
    return this.apps.has(app.trim().toLowerCase());
  }

  assertAppAllowed(app: string, appName?: string): void {
    const allowed = this.isAppAllowed(app) || (appName !== undefined && this.isAppAllowed(appName));
    if (!allowed) {
      throw new TargetNotAllowedError(
        `Desktop app "${app}" is not in the MCP session allow-list (Threat Model T2). ` +
          `Allow it explicitly via --allow-app or allowedApps. ` +
          `Ask the user before adding it to the server's args; the server reads the list when it starts (#222).`,
      );
    }
  }

  isTargetAllowed(target: TargetDescriptor): boolean {
    if (this.targetIds.has(target.id)) {
      return true;
    }
    if ((target.kind === "web" || target.kind === "electron") && target.url) {
      return this.isUrlAllowed(target.url);
    }
    if (target.kind === "desktop" && target.appName) {
      return this.apps.has(target.appName.toLowerCase());
    }
    return false;
  }

  assertTargetAllowed(target: TargetDescriptor): void {
    if (!this.isTargetAllowed(target)) {
      const detail = target.url ?? target.appName ?? target.id;
      throw new TargetNotAllowedError(
        `Target "${target.id}" (${detail}) is not in the MCP session allow-list (Threat Model T2).`,
      );
    }
  }
}
