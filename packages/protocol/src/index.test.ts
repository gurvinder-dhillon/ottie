import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ActionRequestSchema,
  ActionResultSchema,
  CanHandleScoreSchema,
  DriverProviderDescriptorSchema,
  JSON_RPC_ERROR_CODES,
  JSON_RPC_VERSION,
  JsonRpcMessageSchema,
  PROTOCOL_METHODS,
  PROTOCOL_SCHEMAS,
  PROTOCOL_VERSION,
  ParsedSelectorSchema,
  PluginConfigEntrySchema,
  PluginManifestSchema,
  ProtocolRpcRequestSchema,
  SecretRefSchema,
  SemverSchema,
  SnapshotOptionsSchema,
  SnapshotResultSchema,
  TargetDescriptorSchema,
  UiNodeSchema,
  buildAllJsonSchemas,
  definePlugin,
} from "./index.js";
import type { ProtocolSchemaName, UiNode } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const schemasDir = resolve(here, "../schemas");

describe("@taskwright/protocol", () => {
  it("exports a semantic protocol version", () => {
    expect(SemverSchema.parse(PROTOCOL_VERSION)).toBe(PROTOCOL_VERSION);
    expect(SemverSchema.safeParse("not-a-version").success).toBe(false);
  });

  describe("UiNodeSchema", () => {
    const validTree: UiNode = {
      ref: "@s1:e0",
      role: "window",
      name: "Invoice Entry",
      bounds: { x: 0, y: 0, w: 1280, h: 800 },
      states: { enabled: true, visible: true, focused: true },
      hasChildren: true,
      children: [
        {
          ref: "@s1:e1",
          role: "textbox",
          name: "Invoice Number",
          value: "INV-1001",
          automationId: "invoice-number",
          bounds: { x: 20, y: 40, w: 200, h: 32 },
          states: { enabled: true, visible: true, focused: false },
          hasChildren: false,
          nativeAttrs: { tagName: "INPUT" },
        },
        {
          ref: "@s1:e2",
          role: "button",
          name: "Post",
          states: { enabled: true, visible: true, focused: false },
          hasChildren: false,
        },
      ],
    };

    it("accepts a valid recursive UiNode tree", () => {
      expect(UiNodeSchema.parse(validTree)).toEqual(validTree);
    });

    it("rejects invalid roles, empty refs, negative bounds, and invalid children", () => {
      expect(UiNodeSchema.safeParse({ ...validTree, ref: "" }).success).toBe(false);
      expect(UiNodeSchema.safeParse({ ...validTree, role: "not-a-role" }).success).toBe(false);
      expect(
        UiNodeSchema.safeParse({
          ...validTree,
          bounds: { x: 0, y: 0, w: -10, h: 20 },
        }).success,
      ).toBe(false);
      expect(
        UiNodeSchema.safeParse({
          ...validTree,
          children: [{ ref: "@s1:bad", role: "button" }],
        }).success,
      ).toBe(false);
    });
  });

  describe("TargetDescriptorSchema & ParsedSelectorSchema", () => {
    it("accepts web and desktop target descriptors", () => {
      const webTarget = {
        id: "tab-1",
        kind: "web" as const,
        title: "Portal",
        url: "https://example.local/invoices",
      };
      const desktopTarget = {
        id: "win-42",
        kind: "desktop" as const,
        appName: "SAP Logon",
        windowClass: "SAP_FRONTEND_SESSION",
        pid: 4242,
        os: "windows" as const,
      };
      expect(TargetDescriptorSchema.parse(webTarget)).toEqual(webTarget);
      expect(TargetDescriptorSchema.parse(desktopTarget)).toEqual(desktopTarget);
    });

    it("rejects invalid target descriptors", () => {
      expect(TargetDescriptorSchema.safeParse({ id: "", kind: "web" }).success).toBe(false);
      expect(TargetDescriptorSchema.safeParse({ id: "t1", kind: "mobile" }).success).toBe(false);
      expect(TargetDescriptorSchema.safeParse({ id: "t1", kind: "desktop", pid: -1 }).success).toBe(false);
    });

    it("accepts valid chained selectors and rejects empty ones", () => {
      const parsed = {
        raw: "role=dialog[name='Confirm'] >> role=button[name='OK']",
        segments: [
          { role: "dialog" as const, name: "Confirm", nameExact: true },
          { role: "button" as const, name: "OK", nth: 0 },
        ],
      };
      expect(ParsedSelectorSchema.parse(parsed)).toEqual(parsed);
      expect(ParsedSelectorSchema.safeParse({ raw: "x", segments: [] }).success).toBe(false);
    });
  });

  describe("ActionRequestSchema, SecretRefSchema & ActionResultSchema", () => {
    it("accepts valid actions including SecretRef blind injection", () => {
      expect(
        ActionRequestSchema.parse({
          kind: "click",
          button: "left",
          clickCount: 1,
        }),
      ).toEqual({ kind: "click", button: "left", clickCount: 1 });

      expect(
        ActionRequestSchema.parse({
          kind: "fill",
          value: { $secret: "ERP_PASSWORD" },
          clear: true,
        }),
      ).toEqual({
        kind: "fill",
        value: { $secret: "ERP_PASSWORD" },
        clear: true,
      });

      expect(
        ActionRequestSchema.parse({
          kind: "press",
          key: "Enter",
          modifiers: ["meta"],
        }),
      ).toEqual({ kind: "press", key: "Enter", modifiers: ["meta"] });

      expect(ActionRequestSchema.parse({ kind: "read", property: "text" })).toEqual({
        kind: "read",
        property: "text",
      });
    });

    it("rejects malformed actions and SecretRefs", () => {
      expect(ActionRequestSchema.safeParse({ kind: "teleport" }).success).toBe(false);
      expect(ActionRequestSchema.safeParse({ kind: "click", clickCount: 5 }).success).toBe(false);
      expect(SecretRefSchema.safeParse({ $secret: "" }).success).toBe(false);
      expect(SecretRefSchema.safeParse({ $secret: "PW", rawValue: "leak" }).success).toBe(false);
    });

    it("validates ok and error ActionResults", () => {
      expect(ActionResultSchema.parse({ ok: true, value: "42", durationMs: 12 })).toEqual({
        ok: true,
        value: "42",
        durationMs: 12,
      });
      expect(
        ActionResultSchema.parse({
          ok: false,
          error: {
            code: "STALE_REF",
            message: "Element detached",
            retryable: true,
          },
        }),
      ).toMatchObject({ ok: false, error: { code: "STALE_REF" } });

      expect(
        ActionResultSchema.safeParse({
          ok: false,
          error: { code: "UNKNOWN_CODE", message: "boom", retryable: false },
        }).success,
      ).toBe(false);
    });
  });

  describe("DriverProvider, PluginManifest & definePlugin", () => {
    it("validates driver descriptors, snapshot options, and canHandle scores", () => {
      expect(
        DriverProviderDescriptorSchema.parse({
          id: "playwright",
          capabilities: {
            backgroundActions: true,
            skeletonDrill: true,
            nativeQueryPushdown: true,
            screenshots: true,
          },
        }),
      ).toBeDefined();

      expect(SnapshotOptionsSchema.parse({ skeleton: true, maxDepth: 4 })).toEqual({ skeleton: true, maxDepth: 4 });
      expect(SnapshotResultSchema.safeParse({ snapshotId: "", root: {} }).success).toBe(false);

      expect(CanHandleScoreSchema.parse(100)).toBe(100);
      expect(CanHandleScoreSchema.safeParse(101).success).toBe(false);
      expect(CanHandleScoreSchema.safeParse(-1).success).toBe(false);
    });

    it("validates plugin manifests via definePlugin and config pinning", () => {
      const plugin = definePlugin({
        id: "wire-transfer-guard",
        version: "1.0.0",
        provides: {
          hooks: {
            beforeAction() {
              // guard hook
            },
          },
        },
      });

      expect(plugin.manifest).toEqual({
        id: "wire-transfer-guard",
        version: "1.0.0",
        protocolVersion: PROTOCOL_VERSION,
        provides: {
          hooks: ["beforeAction"],
        },
      });

      expect(() =>
        definePlugin({
          id: "Invalid Uppercase ID",
          provides: {},
        }),
      ).toThrow();

      expect(
        PluginManifestSchema.safeParse({
          id: "sap-gui",
          version: "0.1.0",
          protocolVersion: PROTOCOL_VERSION,
          host: "stdio",
          provides: {
            driver: {
              id: "sap-gui",
              capabilities: {
                backgroundActions: false,
                skeletonDrill: true,
                nativeQueryPushdown: true,
                screenshots: true,
              },
            },
          },
        }).success,
      ).toBe(true);

      const validChecksum = `sha256:${"a".repeat(64)}`;
      expect(
        PluginConfigEntrySchema.safeParse({
          id: "sap-gui",
          version: "0.1.0",
          checksum: validChecksum,
          host: "stdio",
          entry: "python3",
          args: ["plugins/sap_gui.py"],
        }).success,
      ).toBe(true);

      expect(
        PluginConfigEntrySchema.safeParse({
          id: "sap-gui",
          version: "0.1.0",
          checksum: "md5:1234",
          host: "stdio",
          entry: "python3",
        }).success,
      ).toBe(false);
    });
  });

  describe("JSON-RPC 2.0 & Protocol RPC messages", () => {
    it("accepts valid JSON-RPC requests, responses, and protocol methods", () => {
      const handshakeReq = {
        jsonrpc: JSON_RPC_VERSION,
        id: 1,
        method: PROTOCOL_METHODS.PLUGIN_HANDSHAKE,
        params: { hostProtocolVersion: PROTOCOL_VERSION },
      };
      expect(ProtocolRpcRequestSchema.parse(handshakeReq)).toEqual(handshakeReq);
      expect(JsonRpcMessageSchema.parse(handshakeReq)).toEqual(handshakeReq);

      const performReq = {
        jsonrpc: JSON_RPC_VERSION,
        id: "req-2",
        method: PROTOCOL_METHODS.DRIVER_PERFORM,
        params: {
          targetId: "tab-1",
          ref: "@s1:e2",
          action: { kind: "click" as const },
        },
      };
      expect(ProtocolRpcRequestSchema.parse(performReq)).toEqual(performReq);

      const errResp = {
        jsonrpc: JSON_RPC_VERSION,
        id: 1,
        error: {
          code: JSON_RPC_ERROR_CODES.PROTOCOL_VERSION_MISMATCH,
          message: "Unsupported protocol version",
        },
      };
      expect(JsonRpcMessageSchema.parse(errResp)).toEqual(errResp);
    });

    it("rejects invalid JSON-RPC envelopes and unknown protocol methods", () => {
      expect(
        JsonRpcMessageSchema.safeParse({
          jsonrpc: "1.0",
          id: 1,
          method: "plugin/handshake",
        }).success,
      ).toBe(false);

      expect(
        ProtocolRpcRequestSchema.safeParse({
          jsonrpc: JSON_RPC_VERSION,
          id: 1,
          method: "driver/unknown",
          params: {},
        }).success,
      ).toBe(false);
    });
  });

  describe("Versioned JSON Schema export", () => {
    it("exports every protocol schema with a version and matches committed files", () => {
      const generated = buildAllJsonSchemas();
      const names = Object.keys(PROTOCOL_SCHEMAS) as ProtocolSchemaName[];

      expect(names.length).toBeGreaterThanOrEqual(10);

      for (const name of names) {
        const schema = generated[name];
        expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
        expect(schema.$id).toContain(`/v${PROTOCOL_VERSION}/${name}.schema.json`);
        expect(schema["x-protocol-version"]).toBe(PROTOCOL_VERSION);

        const committed = JSON.parse(readFileSync(resolve(schemasDir, `${name}.schema.json`), "utf8")) as Record<
          string,
          unknown
        >;
        expect(committed).toEqual(schema);
      }

      const indexDoc = JSON.parse(readFileSync(resolve(schemasDir, "index.json"), "utf8")) as {
        protocolVersion: string;
        schemas: Array<{ name: string }>;
      };
      expect(indexDoc.protocolVersion).toBe(PROTOCOL_VERSION);
      expect(indexDoc.schemas.map((s) => s.name).sort()).toEqual([...names].sort());
    });
  });
});
