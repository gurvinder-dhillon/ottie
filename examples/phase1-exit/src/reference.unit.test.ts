import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverAutomations, placeFor, runAutomationTest, windowsEvidence } from "./reference.js";

// The E1 contract itself: what counts as a reference automation, and where each target is checked.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "tw-ph1-ref-"));
  dirs.push(d);
  return d;
};
const write = (root: string, folder: string, manifest: unknown) => {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, "automation.json"), JSON.stringify(manifest));
};

describe("reference automation contract (PH1-T22 E1)", () => {
  it("accepts a complete manifest and reports every invalid one instead of skipping it", () => {
    const root = tmp();
    write(root, "invoice-entry", {
      id: "invoice-entry",
      title: "Invoice entry",
      targets: ["web", "macos"],
      tests: { ts: ["pnpm", "test"], py: ["uv", "run", "pytest"] },
    });
    write(root, "no-python", { id: "no-python", title: "x", targets: ["web"], tests: { ts: ["pnpm", "test"] } });
    write(root, "wrong-folder", { id: "other", title: "x", targets: ["web"], tests: { ts: ["a"], py: ["b"] } });
    write(root, "bad-target", { id: "bad-target", title: "x", targets: ["mainframe"], tests: { ts: ["a"], py: ["b"] } });
    const found = discoverAutomations(root);
    expect(found.find((f) => f.dir.endsWith("invoice-entry"))?.automation?.targets).toEqual(["web", "macos"]);
    expect(found.filter((f) => f.problem).map((f) => f.dir.split("/").pop())).toEqual(["bad-target", "no-python", "wrong-folder"]);
    expect(discoverAutomations(join(root, "missing"))).toEqual([]);
  });

  it("checks web here, macOS and Linux only on their OS, and Windows from the budgeted run's evidence", () => {
    expect(placeFor("web", "linux")).toBe("here");
    expect(placeFor("macos", "linux")).toBe("elsewhere");
    expect(placeFor("macos", "darwin")).toBe("here");
    expect(placeFor("linux", "darwin")).toBe("elsewhere");
    expect(placeFor("windows", "linux")).toBe("windows-evidence");
    const evidence = join(tmp(), "windows.json");
    expect(windowsEvidence(evidence, "invoice-entry", "ts")).toBeUndefined();
    writeFileSync(
      evidence,
      JSON.stringify({ run: "https://github.com/o/r/actions/runs/1", results: [{ id: "invoice-entry", sdk: "ts", status: "passed" }] }),
    );
    expect(windowsEvidence(evidence, "invoice-entry", "ts")).toBe("passed");
    expect(windowsEvidence(evidence, "invoice-entry", "py")).toBeUndefined();
  });

  it("runs a test command without a shell and reports its output on failure", () => {
    expect(runAutomationTest(process.cwd(), [process.execPath, "-e", "console.log('green')"])).toMatchObject({ ok: true });
    const failed = runAutomationTest(process.cwd(), [process.execPath, "-e", "console.error('red'); process.exit(3)"]);
    expect(failed).toMatchObject({ ok: false });
    expect(failed.output).toContain("red");
    // An argument is never interpreted by a shell.
    expect(runAutomationTest(process.cwd(), [process.execPath, "-e", "process.exit(0)", "; exit 1"]).ok).toBe(true);
  });
});
