import { describe, it } from "vitest";

// Phase 0 exit checks that cannot pass yet. They are listed here so the suite states exactly what is left.
// By default they are reported as "todo"; with TASKWRIGHT_EXIT_STRICT=1 they FAIL, which is the run that proves
// Phase 0 done: it must be green with strict mode on before the Phase 0 milestone closes (PH0-T18).

const PENDING: ReadonlyArray<readonly [check: string, waitingFor: string]> = [
  ["Agent eval: Claude Code authors the hybrid flow through MCP from a one-paragraph prompt", "PH0-T14 (#14), PH0-T15 (#19)"],
  ["`taskwright run` runs the hybrid flow with the web and desktop drivers loaded from config", "PH0-T24 (#119)"],
];

const strict = process.env["TASKWRIGHT_EXIT_STRICT"] === "1";

describe("Phase 0 exit: not done yet", () => {
  for (const [check, waitingFor] of PENDING) {
    if (strict) {
      it(check, () => {
        throw new Error(`not done yet (waiting for ${waitingFor})`);
      });
    } else {
      it.todo(`${check} (waiting for ${waitingFor})`);
    }
  }
});
