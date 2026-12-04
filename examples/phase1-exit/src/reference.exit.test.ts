import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT, pending, report } from "./exit.js";
import {
  REQUIRED_AUTOMATIONS,
  discoverAutomations,
  placeFor,
  runAutomationTest,
  windowsEvidence,
} from "./reference.js";
import type { Target } from "./reference.js";
import { onPath, pythonSdkAvailable } from "./python.js";

// E1: all ten reference automations pass on their target OS in both the TypeScript and the Python SDK.

const REFERENCE_DIR = join(REPO_ROOT, "examples", "reference");
const WINDOWS_EVIDENCE = join(REPO_ROOT, "examples", "phase1-exit", "evidence", "windows.json");
const found = discoverAutomations(REFERENCE_DIR);
const valid = found.flatMap((f) => (f.automation ? [f.automation] : []));

describe("E1 reference automations", () => {
  it(`there are ${REQUIRED_AUTOMATIONS}, each with a valid automation.json`, (ctx) => {
    for (const f of found.filter((x) => x.problem)) {
      report({ criterion: "E1", check: `manifest ${f.dir}`, status: "fail", detail: f.problem ?? "" });
    }
    expect(found.filter((f) => f.problem).map((f) => `${f.dir}: ${f.problem}`)).toEqual([]);
    if (valid.length < REQUIRED_AUTOMATIONS) {
      pending(ctx, "E1", "ten reference automations", `${valid.length}/${REQUIRED_AUTOMATIONS} exist (PH1-T19, #36)`);
      return;
    }
    report({ criterion: "E1", check: "ten reference automations", status: "pass", detail: valid.map((a) => a.id).join(", ") });
  });

  // One check per automation, SDK and target, so the scoreboard shows exactly what is left.
  for (const automation of valid) {
    for (const sdk of ["ts", "py"] as const) {
      for (const target of automation.targets) {
        const check = `${automation.id}/${sdk}/${target}`;
        it(check, (ctx) => {
          if (sdk === "py") {
            // The SDK is part of the repository since PH1-T01: if it is missing, that is a failure, not a pending check.
            expect(pythonSdkAvailable(), "python/taskwright is missing").toBe(true);
            if (!onPath("uv")) {
              pending(ctx, "E1", check, "uv is not installed (the Python SDK's tests run with uv)");
              return;
            }
          }
          const place = placeFor(target as Target);
          if (place === "windows-evidence") {
            const status = windowsEvidence(WINDOWS_EVIDENCE, automation.id, sdk);
            if (status === undefined) {
              pending(ctx, "E1", check, "no result in the budgeted Windows run yet (evidence/windows.json)");
              return;
            }
            report({ criterion: "E1", check, status: status === "passed" ? "pass" : "fail", detail: "Windows run evidence" });
            expect(status).toBe("passed");
            return;
          }
          if (place === "elsewhere") {
            pending(ctx, "E1", check, `runs on ${target}; run the suite there (macOS: locally, with evidence)`);
            return;
          }
          const result = runAutomationTest(REPO_ROOT, automation.tests[sdk]);
          report({ criterion: "E1", check, status: result.ok ? "pass" : "fail", detail: result.ok ? "green" : result.output });
          expect(result.ok, result.output).toBe(true);
        });
      }
    }
  }
});
