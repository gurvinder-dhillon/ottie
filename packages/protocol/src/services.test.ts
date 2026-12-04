import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  PROTOCOL_METHODS,
  ProtocolRpcRequestSchema,
  defineActivity,
  definePlugin,
  defineService,
  satisfiesContract,
} from "./index.js";

describe("services and activities (ADR-006)", () => {
  it("defineService lists the implementation's functions as methods", () => {
    const service = defineService("documents", "1.0.0", {
      parse: async (path: string) => ({ text: path }),
      needsOcr: () => false,
    });
    expect(service.descriptor).toEqual({ name: "documents", contractVersion: "1.0.0", methods: ["parse", "needsOcr"] });
  });

  it("rejects invalid service names and services without methods", () => {
    expect(() => defineService("Documents", "1.0.0", { parse: () => 1 })).toThrow(/lowercase/);
    expect(() => defineService("documents", "1.0.0", {})).toThrow();
    expect(() => defineService("documents", "one", { parse: () => 1 })).toThrow();
    expect(defineService("legacy.sap-gui", "0.1.0", { call: () => 1 }).descriptor.name).toBe("legacy.sap-gui");
  });

  it("defineActivity requires a dotted id and keeps its schemas", () => {
    const activity = defineActivity({
      id: "pdf.parse",
      description: "Parse a PDF",
      input: z.object({ path: z.string() }),
      output: z.object({ text: z.string() }),
      run: ({ path }) => ({ text: path }),
    });
    expect(activity.descriptor).toEqual({ id: "pdf.parse", description: "Parse a PDF" });
    expect(
      defineActivity({
        id: "pdf.toMarkdown",
        description: "Markdown",
        input: z.string(),
        output: z.string(),
        run: (s) => s,
      }).descriptor.id,
    ).toBe("pdf.toMarkdown");
    expect(() =>
      defineActivity({ id: "parse", description: "x", input: z.string(), output: z.string(), run: (s) => s }),
    ).toThrow(/two lowercase segments/);
  });

  it("definePlugin puts services, activities and replaces in the manifest", () => {
    const plugin = definePlugin({
      id: "acme-docs",
      version: "1.2.3",
      replaces: ["documents"],
      provides: {
        services: [defineService("documents", "1.0.0", { parse: () => "" })],
        activities: [
          defineActivity({
            id: "pdf.parse",
            description: "Parse",
            input: z.string(),
            output: z.string(),
            run: (s) => s,
          }),
        ],
      },
    });
    expect(plugin.manifest.provides.services).toEqual([
      { name: "documents", contractVersion: "1.0.0", methods: ["parse"] },
    ]);
    expect(plugin.manifest.provides.activities).toEqual([{ id: "pdf.parse", description: "Parse" }]);
    expect(plugin.manifest.replaces).toEqual(["documents"]);
  });

  it.each([
    ["1.2.0", "^1.0.0", true],
    ["1.2.0", "1.2.0", true],
    ["1.2.5", "^1.2.3", true],
    ["1.2.2", "^1.2.3", false],
    ["1.1.9", "1.2.0", false],
    ["2.0.0", "^1.0.0", false],
    ["0.2.1", "^0.2.0", true],
    ["0.3.0", "^0.2.0", false],
    ["1.0.0-rc.1", "1.0.0", false],
    ["1.0.0-rc.2", "^1.0.0-rc.1", true],
    ["1.0.1-rc.1", "^1.0.0", true],
  ])("satisfiesContract(%s, %s) is %s", (provided, required, expected) => {
    expect(satisfiesContract(provided, required)).toBe(expected);
  });

  it("validates service/call requests in the RPC union", () => {
    const ok = ProtocolRpcRequestSchema.safeParse({
      jsonrpc: "2.0",
      id: 7,
      method: PROTOCOL_METHODS.SERVICE_CALL,
      params: { service: "documents", method: "parse", args: ["a.pdf"] },
    });
    expect(ok.success).toBe(true);
    const bad = ProtocolRpcRequestSchema.safeParse({
      jsonrpc: "2.0",
      id: 7,
      method: PROTOCOL_METHODS.SERVICE_CALL,
      params: { service: "Documents", method: "parse", args: [] },
    });
    expect(bad.success).toBe(false);
  });
});
