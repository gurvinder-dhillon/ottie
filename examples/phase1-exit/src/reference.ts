// SPDX-License-Identifier: Apache-2.0
// E1 (PH1-T22): "all ten reference automations pass on their target OS in both TypeScript and Python". The reference
// automations are PH1-T19's work; this is the contract the exit suite holds them to. Each lives in
// examples/reference/<id>/ with an automation.json:
//
//   {
//     "id": "invoice-entry",
//     "title": "Enter an invoice in the web portal and the ERP",
//     "targets": ["web", "macos"],                       // where it must pass: web | macos | windows | linux
//     "tests": {                                          // commands, as argument arrays (never run through a shell)
//       "ts": ["pnpm", "--filter", "reference-invoice-entry", "test"],
//       "py": ["uv", "run", "--all-packages", "pytest", "examples/reference/invoice-entry/python"]
//     }
//   }
//
// Where each target runs: `web` and `linux` here (Linux CI, or any machine), `macos` on a Mac (local evidence),
// `windows` in the one budgeted Windows run, whose results are committed as evidence/windows.json.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "@taskwright/sdk";

export const REQUIRED_AUTOMATIONS = 10;

export const TargetSchema = z.enum(["web", "macos", "windows", "linux"]);
export type Target = z.infer<typeof TargetSchema>;

const CommandSchema = z.array(z.string().min(1)).min(1);

export const ReferenceAutomationSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes"),
  title: z.string().min(1),
  targets: z.array(TargetSchema).min(1),
  tests: z.object({ ts: CommandSchema, py: CommandSchema }),
});
export type ReferenceAutomation = z.infer<typeof ReferenceAutomationSchema>;

export interface DiscoveredAutomation {
  readonly dir: string;
  readonly automation?: ReferenceAutomation;
  /** Why its automation.json is not valid, if it is not. */
  readonly problem?: string;
}

/** Every examples/reference/<id>/automation.json, valid or not (an invalid one is a failure, never skipped). */
export function discoverAutomations(referenceDir: string): DiscoveredAutomation[] {
  if (!existsSync(referenceDir)) return [];
  return readdirSync(referenceDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(referenceDir, d.name, "automation.json")))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((d) => {
      const dir = join(referenceDir, d.name);
      try {
        const parsed = ReferenceAutomationSchema.safeParse(JSON.parse(readFileSync(join(dir, "automation.json"), "utf8")));
        if (!parsed.success) return { dir, problem: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
        if (parsed.data.id !== d.name) return { dir, problem: `id "${parsed.data.id}" does not match its folder "${d.name}"` };
        return { dir, automation: parsed.data };
      } catch (error) {
        return { dir, problem: error instanceof Error ? error.message : String(error) };
      }
    });
}

/** Where a target can be checked from this machine: run it here, read the Windows evidence, or not at all. */
export function placeFor(target: Target, platform: NodeJS.Platform = process.platform): "here" | "windows-evidence" | "elsewhere" {
  if (target === "web") return "here";
  if (target === "linux") return platform === "linux" ? "here" : "elsewhere";
  if (target === "macos") return platform === "darwin" ? "here" : "elsewhere";
  return platform === "win32" ? "here" : "windows-evidence";
}

export const WindowsEvidenceSchema = z.object({
  /** The workflow_dispatch run that produced it. */
  run: z.string().url(),
  results: z.array(z.object({ id: z.string(), sdk: z.enum(["ts", "py"]), status: z.enum(["passed", "failed"]) })),
});

/** Whether the committed Windows evidence shows `id` passing in `sdk`; undefined when there is no evidence yet. */
export function windowsEvidence(evidenceFile: string, id: string, sdk: "ts" | "py"): "passed" | "failed" | undefined {
  if (!existsSync(evidenceFile)) return undefined;
  const evidence = WindowsEvidenceSchema.parse(JSON.parse(readFileSync(evidenceFile, "utf8")));
  return evidence.results.find((r) => r.id === id && r.sdk === sdk)?.status;
}

/** Runs one automation's test command for one SDK from the repository root; returns the tail of its output. */
export function runAutomationTest(
  repoRoot: string,
  command: readonly string[],
): { ok: boolean; output: string } {
  const [file, ...args] = command;
  try {
    const out = execFileSync(file as string, args, { cwd: repoRoot, encoding: "utf8", stdio: "pipe", timeout: 600_000 });
    return { ok: true, output: out.slice(-500) };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string };
    return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(-800) || e.message };
  }
}
