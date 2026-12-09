// SPDX-License-Identifier: Apache-2.0
// Code locations for traces (PH1-T09): the first stack frame outside the SDK's own files, as `file:line:column`.

import { realpathSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const FRAME = /\(?((?:file:\/\/)?\/?[^\s()]+?):(\d+):(\d+)\)?$/;

/**
 * A frame's file as a path. A module imported with a query (the CLI's `?v=` cache key) keeps it in the frame: a
 * `file://` URL drops it when converted, and a plain path (as Vite's module runner reports frames) drops it here.
 */
function toPath(file: string): string {
  return file.startsWith("file://") ? fileURLToPath(file) : file.replace(/[?#].*$/, "");
}

/**
 * SDK modules whose frames are skipped, as `<package folder>|<file stem>`. Matching on the stem covers both the built
 * file (`dist/runtime.js`) and its source-mapped original (`src/runtime.ts`) that stack traces may report.
 */
const internal = new Set<string>();

function key(path: string): string {
  return `${dirname(dirname(path))}|${basename(path).replace(/\.(js|ts|mjs)$/, "")}`;
}

/** @internal Registers a module (by its `import.meta.url`) as SDK-internal. */
export function markInternal(moduleUrl: string): void {
  internal.add(key(toPath(moduleUrl)));
}
markInternal(import.meta.url);

/** @internal Where the flow called into the SDK, as an absolute `file:line:column`, or `undefined`. */
export function callerLocation(): string | undefined {
  for (const line of (new Error().stack ?? "").split("\n").slice(1)) {
    const match = FRAME.exec(line.trim());
    if (!match?.[1]) continue;
    const file = match[1];
    if (file.startsWith("node:") || file.includes("/node_modules/")) continue;
    const path = toPath(file);
    if (internal.has(key(path))) continue;
    return `${path}:${match[2]}:${match[3]}`;
  }
  return undefined;
}

/** @internal Makes a `file:line:column` location relative to `base` (resolved through symlinks, like stack paths). */
export function relativeLocation(location: string, base: string): string {
  const match = /^(.*):(\d+):(\d+)$/.exec(location);
  if (!match?.[1]) return location;
  let root = base;
  try {
    root = realpathSync(base);
  } catch {
    // keep base as given
  }
  return `${relative(root, match[1]) || match[1]}:${match[2]}:${match[3]}`;
}
