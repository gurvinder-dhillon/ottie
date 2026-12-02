import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "./index.js";

describe("@taskwright/protocol", () => {
  it("exports a semantic protocol version", () => {
    expect(PROTOCOL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
