import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "@taskwright/sdk";

const REFERENCE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().min(1),
  targets: z.array(z.enum(["web", "macos", "windows", "linux"])).min(1),
  tests: z.object({
    ts: z.array(z.string().min(1)).min(1),
    py: z.array(z.string().min(1)).min(1),
  }),
});

describe("Reference automations manifests (PH1-T19)", () => {
  it("contains 10 valid reference automations with both TS and Python test commands", () => {
    const dirs = readdirSync(REFERENCE_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(REFERENCE_DIR, d.name, "automation.json")))
      .map((d) => d.name)
      .sort();

    expect(dirs).toHaveLength(10);
    for (const id of dirs) {
      const raw = JSON.parse(readFileSync(join(REFERENCE_DIR, id, "automation.json"), "utf8")) as unknown;
      const parsed = ManifestSchema.parse(raw);
      expect(parsed.id).toBe(id);
      expect(existsSync(join(REFERENCE_DIR, id, "ts", "flow.test.ts"))).toBe(true);
      expect(existsSync(join(REFERENCE_DIR, id, "python", "test_flow.py"))).toBe(true);
    }
  });
});
