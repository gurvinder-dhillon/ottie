import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createRuntime } from "@ottie-ai/sdk";
import type { Workflow } from "@ottie-ai/sdk";
import { createExitKernel } from "./kernel.js";

// Phase 0 exit check: "Agent eval: Claude Code authors the hybrid flow through MCP from a one-paragraph prompt;
// transcript, code and trace attached." The eval itself runs locally (agent-eval/run-eval.mjs: it needs a Claude
// Code login and macOS). This test checks the evidence it committed, everywhere, and on macOS runs the flow the
// agent wrote again. Without evidence the check is "todo", and with OTTIE_EXIT_STRICT=1 it fails.

const here = fileURLToPath(new URL(".", import.meta.url));
const evalDir = resolve(here, "../agent-eval");
const evidence = join(evalDir, "evidence");
const resultFile = join(evidence, "result.json");
const strict = process.env["OTTIE_EXIT_STRICT"] === "1";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface EvalResult {
  passed: boolean;
  checks: Record<string, boolean>;
  promptSha256: string;
  flowSha256: string;
  claudeCode: string | null;
  model: string | null;
  session: { toolCalls: Record<string, number> };
  runs: Array<{ status: string; model_calls: number; portalSubmissions: number }>;
}

const hasEvidence = existsSync(resultFile);

/** The project's name when this evidence was recorded (renamed to Ottie in PH1-T26, ADR-008). */
const OLD_NAME = ["task", "wright"].join("");

describe("Phase 0 exit: Claude Code authors the hybrid flow through MCP", () => {
  if (!hasEvidence) {
    if (strict) {
      it("agent eval evidence exists", () => {
        throw new Error("no agent eval evidence: run examples/hybrid-web-desktop/agent-eval/run-eval.mjs on macOS");
      });
    } else {
      it.todo("agent eval evidence exists (run agent-eval/run-eval.mjs on macOS)");
    }
    return;
  }

  const result = JSON.parse(readFileSync(resultFile, "utf8")) as EvalResult;
  const flow = readFileSync(join(evidence, "authored-flow.mjs"), "utf8");
  const transcript = readFileSync(join(evidence, "transcript.jsonl"), "utf8");

  it("the eval passed every check, for the committed prompt and the committed flow", () => {
    expect(result.checks).toMatchObject({
      flowWritten: true,
      usesSecretReference: true,
      secretReachedPortal: true,
      noSecretInFlow: true,
      noSecretInTranscript: true,
      bothRunsCompleted: true,
      zeroModelCalls: true,
      oneSubmissionPerRun: true,
      usedMcpTools: true,
    });
    expect(result.passed).toBe(true);
    expect(result.promptSha256).toBe(sha256(readFileSync(join(evalDir, "prompt.md"), "utf8").trim()));
    expect(result.flowSha256).toBe(sha256(flow));
    expect(result.runs.map((r) => [r.status, r.model_calls, r.portalSubmissions])).toEqual([
      ["completed", 0, 1],
      ["completed", 0, 1],
    ]);
    expect(result.claudeCode).toBeTruthy();
  });

  it("the agent used the authoring MCP tools, and only a secret reference in the flow", () => {
    // The evidence was recorded before the rename to Ottie (PH1-T26), when the MCP server had the old name.
    const calls = (tool: string) =>
      result.session.toolCalls[`mcp__ottie__${tool}`] ?? result.session.toolCalls[`mcp__${OLD_NAME}__${tool}`] ?? 0;
    for (const tool of ["snapshot", "try_step", "run"]) {
      expect(calls(tool)).toBeGreaterThan(0);
    }
    expect(flow).toMatch(/\bsecret\(|secrets\.ref\(/); // `secret("NAME")` in function-style flows (ADR-009)
    expect(flow).toContain("PORTAL_API_SECRET");
    expect(flow).not.toMatch(/tw-agent-eval-secret-/);
  });

  it("the committed transcript is sanitized: no secret, no machine paths", () => {
    expect(transcript).not.toMatch(/tw-agent-eval-secret-[0-9a-f]+/);
    expect(transcript).not.toMatch(/\/Users\/|\/home\/|\/private\/var\/|\/private\/tmp\/|var-folders/);
    expect(transcript.split("\n").filter(Boolean).length).toBeGreaterThan(3);
  });

  // Launches the fixture app, so only in the full exit run (`test:exit`), never in a plain `pnpm test`.
  it.skipIf(process.platform !== "darwin" || process.env["OTTIE_EXIT_FULL"] !== "1")(
    "the flow the agent wrote runs again on macOS: completed, zero model calls, one submission",
    async () => {
      const web = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
        startWebFixtureServer(): Promise<{ url: string; submissions: unknown[]; close(): Promise<void> }>;
      };
      const mac = (await import(pathToFileURL(resolve(here, "../../../fixtures/macos-app/build.mjs")).href)) as {
        buildMacosFixtureApp(): unknown;
      };
      const fixture = await web.startWebFixtureServer();
      mac.buildMacosFixtureApp(); // the agent wrote the fixture app's bundle id into its flow
      const work = mkdtempSync(join(tmpdir(), "tw-agent-eval-rerun-"));
      const { kernel } = await createExitKernel({ journal: join(work, "j.db"), secret: "rerun-secret-1b9e", desktop: true });
      try {
        // The agent wrote the portal URL and the app id into its flow; point them at this run's fixtures.
        // The flow was written before the rename to Ottie (PH1-T26): it imports the SDK under its old package name.
        const source = flow
          .replaceAll("<portal>", fixture.url.replace(/\/$/, ""))
          .replaceAll(`@${OLD_NAME}/`, "@ottie-ai/");
        const file = join(evalDir, `.rerun-${process.pid}.mjs`);
        writeFileSync(file, source);
        let authored: Workflow;
        try {
          const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
          authored = (mod["default"] ?? Object.values(mod)[0]) as Workflow;
        } finally {
          rmSync(file, { force: true });
        }
        const shape = (authored.input as unknown as { shape?: Record<string, unknown> }).shape ?? {};
        const input: Record<string, unknown> = {};
        for (const key of Object.keys(shape)) {
          if (/amount|total|sum/i.test(key)) input[key] = 450;
          else if (/invoice|number|id/i.test(key)) input[key] = "INV-EVAL-RERUN";
        }
        const runtime = createRuntime({ kernel, project: "phase0-exit", environment: "macos-local" });
        const outcome = await runtime.run(authored, input as never, { runId: "agent-eval-rerun", trigger: { kind: "test" } });
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: "completed" });
        expect((await runtime.eventSummary("agent-eval-rerun")).model_calls).toBe(0);
        expect(fixture.submissions).toHaveLength(1);
      } finally {
        await kernel.dispose();
        await fixture.close();
        rmSync(work, { recursive: true, force: true });
      }
    },
    240_000,
  );
});
