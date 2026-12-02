import { describe, expect, it } from "vitest";
import plugin, { createPlaywrightProvider, normaliseDomRole, redactActionForEvent, scoreWebTarget } from "./index.js";

describe("@taskwright/provider-playwright unit tests", () => {
  it("exports a valid definePlugin manifest", () => {
    expect(plugin.manifest.id).toBe("provider-playwright");
    expect(plugin.manifest.provides.driver?.id).toBe("playwright");
    expect(plugin.manifest.provides.driver?.capabilities.screenshots).toBe(true);
  });

  it("scores web and electron targets at 100 and other surfaces at 0", () => {
    expect(scoreWebTarget({ id: "t1", kind: "web", url: "http://localhost" })).toBe(100);
    expect(scoreWebTarget({ id: "t2", kind: "electron", appName: "Slack" })).toBe(100);
    expect(scoreWebTarget({ id: "t3", kind: "desktop", appName: "Notes" })).toBe(0);
    expect(scoreWebTarget({ id: "t4", kind: "vision" })).toBe(0);
  });

  it("normalises HTML tags, input types, and ARIA roles to CanonicalRole", () => {
    expect(normaliseDomRole("BUTTON")).toBe("button");
    expect(normaliseDomRole("a")).toBe("link");
    expect(normaliseDomRole("input", "checkbox")).toBe("checkbox");
    expect(normaliseDomRole("input", "password")).toBe("textbox");
    expect(normaliseDomRole("input", "submit")).toBe("button");
    expect(normaliseDomRole("select")).toBe("combobox");
    expect(normaliseDomRole("div", undefined, "dialog")).toBe("dialog");
    expect(normaliseDomRole("div", undefined, "gridcell")).toBe("cell");
    expect(normaliseDomRole("div")).toBe("custom");
  });

  it("redacts SecretRef values in action telemetry events (Threat Model T1)", () => {
    const redactedFill = redactActionForEvent({
      kind: "fill",
      value: { $secret: "ERP_PASSWORD" },
    });
    expect(redactedFill["value"]).toBe("[REDACTED:$secret:ERP_PASSWORD]");

    const redactedType = redactActionForEvent({
      kind: "type",
      text: { $secret: "API_TOKEN" },
    });
    expect(redactedType["text"]).toBe("[REDACTED:$secret:API_TOKEN]");
  });

  it("returns TARGET_NOT_FOUND for unknown targets without launching a browser", async () => {
    const provider = createPlaywrightProvider();
    const res = await provider.perform("missing-target", "@pw-0:e1", {
      kind: "click",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("TARGET_NOT_FOUND");
    }
    await provider.dispose?.();
  });
});
