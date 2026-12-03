import { execFileSync } from "node:child_process";

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means the process exists but is owned by another user.
    return code === "EPERM";
  }
}

/**
 * Checks whether any member of POSIX process group `pgid` is still alive
 * (including grandchildren reparented to PID 1 after the group leader exited).
 */
export function isProcessGroupAlive(pgid: number): boolean {
  if (process.platform === "win32" || !Number.isInteger(pgid) || pgid <= 0) {
    return false;
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

/**
 * Queries the OS process table for direct and transitive descendant PIDs
 * of `rootPid` on POSIX systems.
 */
export function listProcessTreePids(rootPid: number): number[] {
  if (process.platform === "win32" || !Number.isInteger(rootPid) || rootPid <= 0) {
    return isProcessAlive(rootPid) ? [rootPid] : [];
  }

  let output = "";
  try {
    output = execFileSync("ps", ["-eo", "pid=,ppid="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return isProcessAlive(rootPid) ? [rootPid] : [];
  }

  const childrenByParent = new Map<number, number[]>();
  const existing = new Set<number>();

  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) {
      continue;
    }
    existing.add(pid);
    const list = childrenByParent.get(ppid);
    if (list) {
      list.push(pid);
    } else {
      childrenByParent.set(ppid, [pid]);
    }
  }

  const found: number[] = [];
  const queue: number[] = [];
  if (existing.has(rootPid)) {
    queue.push(rootPid);
  }

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      continue;
    }
    found.push(current);
    const children = childrenByParent.get(current);
    if (children) {
      for (const child of children) {
        queue.push(child);
      }
    }
  }

  return found;
}

function sendSignalToTree(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      // Process already exited.
    }
    return;
  }

  // Try killing the detached process group first (-pid), then fall back to pid.
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already exited.
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Terminates a child process and its entire process group/tree, escalating
 * from SIGTERM to SIGKILL if it does not exit within `graceMs`.
 */
export async function terminateProcessTree(pid: number, graceMs = 1500): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  const aliveBefore = listProcessTreePids(pid);
  if (aliveBefore.length === 0 && !isProcessAlive(pid) && !isProcessGroupAlive(pid)) {
    return;
  }

  sendSignalToTree(pid, "SIGTERM");

  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid) && !isProcessGroupAlive(pid) && listProcessTreePids(pid).length === 0) {
      return;
    }
    await delay(25);
  }

  // Escalate to SIGKILL for the entire group and any lingering descendants.
  sendSignalToTree(pid, "SIGKILL");
  for (const lingeringPid of listProcessTreePids(pid)) {
    try {
      process.kill(lingeringPid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }

  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline) {
    if (!isProcessAlive(pid) && !isProcessGroupAlive(pid) && listProcessTreePids(pid).length === 0) {
      return;
    }
    await delay(25);
  }
}

/**
 * Synchronous best-effort kill for `process.on("exit")` last-resort cleanup.
 */
export function terminateProcessTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  sendSignalToTree(pid, "SIGKILL");
}
