import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "./index.js";

describe("@taskwright/protocol", () => {
  it("exports a semantic protocol version", () => {
    expect(PROTOCOL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("deliberate failure to prove CI catches failing tests", () => {
    expect(PROTOCOL_VERSION).toBe("0.0.0-deliberate-ci-red-proof");
  });
});
