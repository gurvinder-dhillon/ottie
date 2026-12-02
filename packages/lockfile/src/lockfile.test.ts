import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SecretMasker } from "@taskwright/core";
import type { UiNode } from "@taskwright/protocol";
import {
  LOCKFILE_VERSION,
  createLockfileSession,
  loadLockfile,
  lockfileKey,
  lockfilePathForFlow,
  parseLockfile,
  saveLockfile,
} from "./index.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-lockfile-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function buildFixtureTree(secretInField = ""): UiNode {
  return {
    ref: "@s1:root",
    role: "window",
    name: "Invoice Portal",
    states: { enabled: true, visible: true, focused: true },
    hasChildren: true,
    children: [
      {
        ref: "@s1:heading",
        role: "text",
        name: "Submit Invoice",
        states: { enabled: true, visible: true, focused: false },
        hasChildren: false,
      },
      {
        ref: "@s1:invoice",
        role: "textbox",
        name: "Invoice Number",
        automationId: "invoice-number",
        value: "INV-2026-01",
        states: { enabled: true, visible: true, focused: false },
        hasChildren: false,
        nativeAttrs: { tagName: "INPUT", type: "text", label: "Invoice Number", nativeRef: "@s1:invoice" },
      },
      {
        ref: "@s1:secret",
        role: "textbox",
        name: "API Secret",
        automationId: "api-secret",
        value: secretInField,
        states: { enabled: true, visible: true, focused: false },
        hasChildren: false,
        nativeAttrs: {
          tagName: "INPUT",
          type: "password",
          label: "API Secret",
          placeholder: secretInField ? `Token: ${secretInField}` : "Enter token",
          value: secretInField,
        },
      },
      {
        ref: "@s1:post",
        role: "button",
        name: "Post Invoice",
        automationId: "post-invoice",
        states: { enabled: true, visible: true, focused: false },
        hasChildren: false,
        nativeAttrs: { tagName: "BUTTON", variant: "primary" },
      },
    ],
  };
}

describe("@taskwright/lockfile (PH0-T09 / ADR-005)", () => {
  it("Round-trip test: recording the same flow twice produces byte-identical lockfiles", () => {
    const dir = tempDir();
    const flowPath = join(dir, "invoice-entry.flow.ts");
    const tree = buildFixtureTree();
    const app = {
      id: "invoice-portal",
      kind: "web" as const,
      url: "http://127.0.0.1:4100",
      version: "1.0.0",
    };

    const recordRun = () => {
      const session = createLockfileSession({ flowId: "finance.invoice-entry", app });
      session.record("fill-invoice", "Invoice Number", {
        root: tree,
        ref: "@s1:invoice",
        selector: "id=invoice-number",
        driver: "playwright",
      });
      session.record("post-invoice", "Post Invoice", {
        root: tree,
        ref: "@s1:post",
        selector: "role=button[name='Post Invoice']",
        driver: "playwright",
      });
      return session.toLockfile();
    };

    const path1 = saveLockfile(flowPath, recordRun());
    const bytes1 = readFileSync(path1);

    const path2 = saveLockfile(flowPath, recordRun());
    const bytes2 = readFileSync(path2);

    expect(path1).toBe(join(dir, "invoice-entry.lock.json"));
    expect(path2).toBe(path1);
    expect(Buffer.compare(bytes1, bytes2)).toBe(0);

    const loaded = loadLockfile(flowPath);
    expect(loaded?.lockfileVersion).toBe(LOCKFILE_VERSION);
    expect(Object.keys(loaded?.entries ?? {})).toEqual([
      lockfileKey("fill-invoice", "Invoice Number"),
      lockfileKey("post-invoice", "Post Invoice"),
    ]);
  });

  it("Refactor test: moving a step to a different position produces zero lockfile diff", () => {
    const tree = buildFixtureTree();
    const app = { id: "invoice-portal", kind: "web" as const, url: "http://127.0.0.1:4100" };

    // Order A: fill-invoice -> auth -> post-invoice
    const sessionA = createLockfileSession({ flowId: "finance.invoice-entry", app });
    sessionA.record("fill-invoice", "Invoice Number", {
      root: tree,
      ref: "@s1:invoice",
      selector: "id=invoice-number",
      driver: "playwright",
    });
    sessionA.record("auth", "API Secret", {
      root: tree,
      ref: "@s1:secret",
      selector: "id=api-secret",
      driver: "playwright",
      sensitive: true,
    });
    sessionA.record("post-invoice", "Post Invoice", {
      root: tree,
      ref: "@s1:post",
      selector: "role=button[name='Post Invoice']",
      driver: "playwright",
    });

    // Order B (refactored): post-invoice -> fill-invoice -> auth
    const sessionB = createLockfileSession({ flowId: "finance.invoice-entry", app });
    sessionB.record("post-invoice", "Post Invoice", {
      root: tree,
      ref: "@s1:post",
      selector: "role=button[name='Post Invoice']",
      driver: "playwright",
    });
    sessionB.record("fill-invoice", "Invoice Number", {
      root: tree,
      ref: "@s1:invoice",
      selector: "id=invoice-number",
      driver: "playwright",
    });
    sessionB.record("auth", "API Secret", {
      root: tree,
      ref: "@s1:secret",
      selector: "id=api-secret",
      driver: "playwright",
      sensitive: true,
    });

    expect(sessionA.toJson()).toBe(sessionB.toJson());
  });

  it("Masking test: no crop or attribute contains an injected secret value (Threat Model T1)", () => {
    const SECRET_VALUE = "tw-lockfile-secret-9a8b7c6d";
    const masker = new SecretMasker();
    masker.register(SECRET_VALUE);

    const tree = buildFixtureTree(SECRET_VALUE);
    const session = createLockfileSession({
      flowId: "finance.invoice-entry",
      mask: (text) => masker.maskString(text),
    });

    // Even if a caller passes a cropFile on a sensitive field or a secret leaks into an attribute,
    // the lockfile MUST scrub the secret and omit cropFile on sensitive fields.
    const secretEntry = session.record("auth", "API Secret", {
      root: tree,
      ref: "@s1:secret",
      selector: `id=api-secret`,
      driver: "playwright",
      sensitive: true,
      cropFile: "crops/api-secret.png",
    });

    const postEntry = session.record("post-invoice", "Post Invoice", {
      root: tree,
      ref: "@s1:post",
      selector: "role=button[name='Post Invoice']",
      driver: "playwright",
      cropFile: "crops/post-invoice.png",
    });

    expect(secretEntry.sensitive).toBe(true);
    expect(secretEntry.cropFile).toBeUndefined();
    expect(postEntry.cropFile).toBe("crops/post-invoice.png");

    const serialized = session.toJson();
    expect(serialized).not.toContain(SECRET_VALUE);
    expect(serialized).not.toContain("crops/api-secret.png");
    expect(serialized).toContain("[REDACTED]");
  });

  it("resolves targets from a recorded lockfile via selector and deterministic automationId fallback", () => {
    const tree = buildFixtureTree();
    const session = createLockfileSession({ flowId: "finance.invoice-entry" });
    session.record("post-invoice", "Post Invoice", {
      root: tree,
      ref: "@s1:post",
      selector: "role=button[name='Post Invoice']",
      driver: "playwright",
    });

    // Primary resolution via selector.
    const resolved1 = session.resolve("post-invoice", "Post Invoice", tree);
    expect(resolved1?.strategy).toBe("selector");
    expect(resolved1?.node.ref).toBe("@s1:post");

    // Button label changed slightly, but automationId + role still uniquely identify it.
    const renamedTree: UiNode = {
      ...tree,
      children: (tree.children ?? []).map((ch) => (ch.ref === "@s1:post" ? { ...ch, name: "Submit & Post" } : ch)),
    };
    const resolved2 = session.resolve("post-invoice", "Post Invoice", renamedTree);
    expect(resolved2?.strategy).toBe("automationId");
    expect(resolved2?.node.ref).toBe("@s1:post");

    // Key rename helper (ADR-005 §4).
    expect(session.renameKey("post-invoice", "Post Invoice", "submit-step", "Post Button")).toBe(true);
    expect(session.get("post-invoice", "Post Invoice")).toBeUndefined();
    expect(session.get("submit-step", "Post Button")).toBeDefined();
  });

  it("supports environment overlays and rejects unsupported lockfileVersion", () => {
    const dir = tempDir();
    const flowPath = join(dir, "invoice-entry.flow.ts");
    const tree = buildFixtureTree();

    expect(lockfilePathForFlow(flowPath)).toBe(join(dir, "invoice-entry.lock.json"));
    expect(lockfilePathForFlow(flowPath, "staging")).toBe(join(dir, "invoice-entry.lock.staging.json"));

    const baseSession = createLockfileSession({
      flowId: "finance.invoice-entry",
      app: { id: "portal", kind: "web", url: "https://prod.example" },
    });
    baseSession.record("fill-invoice", "Invoice Number", {
      root: tree,
      ref: "@s1:invoice",
      selector: "id=invoice-number",
      driver: "playwright",
    });
    baseSession.record("post-invoice", "Post Invoice", {
      root: tree,
      ref: "@s1:post",
      selector: "role=button[name='Post Invoice']",
      driver: "playwright",
    });
    saveLockfile(flowPath, baseSession.toLockfile());

    const stagingSession = createLockfileSession({
      flowId: "finance.invoice-entry",
      app: { id: "portal", kind: "web", url: "https://staging.example" },
    });
    stagingSession.record("post-invoice", "Post Invoice", {
      root: tree,
      ref: "@s1:post",
      selector: "role=button[name='Post Invoice (Staging)']",
      driver: "playwright",
    });
    saveLockfile(flowPath, stagingSession.toLockfile(), { env: "staging" });

    const merged = loadLockfile(flowPath, { env: "staging" });
    expect(merged?.app?.url).toBe("https://staging.example");
    expect(merged?.entries[lockfileKey("fill-invoice", "Invoice Number")]?.selector).toBe("id=invoice-number");
    expect(merged?.entries[lockfileKey("post-invoice", "Post Invoice")]?.selector).toBe(
      "role=button[name='Post Invoice (Staging)']",
    );

    expect(() => parseLockfile(JSON.stringify({ lockfileVersion: 99, flowId: "x", entries: {} }))).toThrow();
  });
});
