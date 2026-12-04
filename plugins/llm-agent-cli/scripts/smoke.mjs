#!/usr/bin/env node
// Live smoke test (not run in CI): one tiny `classify`-shaped call through each coding-agent CLI installed here, on
// your own login. Each call counts against that agent's plan. Usage: node scripts/smoke.mjs [agent ...]
import { execFileSync } from "node:child_process";
import { PRESETS, createLlmService } from "../dist/index.js";

const wanted = process.argv.slice(2);
const request = {
  system: "You classify the input.",
  prompt: "My parcel arrived broken and I want my money back.",
  schema: {
    type: "object",
    properties: { label: { enum: ["refund", "complaint", "other"] }, confidence: { type: "number" } },
    required: ["label", "confidence"],
  },
};
const installed = (cmd) => {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
for (const [agent, preset] of Object.entries(PRESETS)) {
  if (wanted.length > 0 && !wanted.includes(agent)) continue;
  if (!installed(preset.command)) {
    console.log(`- ${agent}: ${preset.command} not installed`);
    continue;
  }
  const started = Date.now();
  try {
    const r = await createLlmService({ options: { agent, timeoutMs: 180_000 } }).generateObject(request);
    console.log(`✓ ${agent}: ${JSON.stringify(r.object)} (${Date.now() - started} ms, ${JSON.stringify(r.usage)})`);
  } catch (error) {
    console.log(`✗ ${agent}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
