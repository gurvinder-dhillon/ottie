// SPDX-License-Identifier: Apache-2.0
// Reference automation #3 (TypeScript): multi-step employee onboarding with durable replay.

import { describe, expect, it } from "vitest";
import { getExecutor } from "@taskwright/journal";
import { workflow, z } from "@taskwright/sdk";
import { createReferenceEnv, startLocalPortal } from "../../shared/harness.js";

const HR_HTML = `<!doctype html>
<html><body>
  <h1>HR Onboarding</h1>
  <input id="emp-name" aria-label="Full Name" />
  <input id="emp-dept" aria-label="Department" />
  <button id="create-profile" type="button">Create Profile</button>
  <div id="profile-id"></div>
  <input id="laptop-model" aria-label="Laptop Model" />
  <button id="assign-equip" type="button">Assign Equipment</button>
  <div id="equip-status"></div>
  <script>
    let seq = 0;
    document.getElementById('create-profile').addEventListener('click', async () => {
      seq += 1;
      const name = document.getElementById('emp-name').value;
      await fetch('/api/profile', { method: 'POST', body: name });
      document.getElementById('profile-id').textContent = 'EMP-' + seq + ':' + name;
    });
    document.getElementById('assign-equip').addEventListener('click', async () => {
      const model = document.getElementById('laptop-model').value;
      await fetch('/api/equip', { method: 'POST', body: model });
      document.getElementById('equip-status').textContent = 'Assigned ' + model;
    });
  </script>
</body></html>`;

export const onboardingFlow = workflow({
  id: "ref.employee-onboarding",
  version: "1.0.0",
  input: z.object({ portal: z.string().url(), name: z.string(), dept: z.string(), laptop: z.string() }),
  async run(ctx, input) {
    const page = await ctx.web.open(input.portal);
    const profile = await ctx.step("create-profile", async () => {
      await page.locator("id=emp-name").fill(input.name);
      await page.locator("id=emp-dept").fill(input.dept);
      await page.locator("role=button[name='Create Profile']").click();
      const badge = page.locator("id=profile-id");
      await badge.waitFor({ hasText: input.name });
      return badge.textContent();
    });
    const equipment = await ctx.step("assign-equipment", async () => {
      await page.locator("id=laptop-model").fill(input.laptop);
      await page.locator("role=button[name='Assign Equipment']").click();
      const status = page.locator("id=equip-status");
      await status.waitFor({ hasText: input.laptop });
      return status.textContent();
    });
    return { profile, equipment };
  },
});

describe("reference/employee-onboarding (TS)", () => {
  it("completes multi-step onboarding and replays without duplicate POSTs on resume", async () => {
    let profilePosts = 0;
    let equipPosts = 0;
    const portal = await startLocalPortal((req, res) => {
      if (req.method === "POST" && req.url === "/api/profile") {
        profilePosts += 1;
        res.writeHead(200);
        res.end("ok");
        return;
      }
      if (req.method === "POST" && req.url === "/api/equip") {
        equipPosts += 1;
        res.writeHead(200);
        res.end("ok");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(HR_HTML);
    });
    const env = await createReferenceEnv("employee-onboarding");
    try {
      const input = { portal: portal.url, name: "Ada Lovelace", dept: "Engineering", laptop: "MacBook-Pro" };
      const first = await env.runtime.run(onboardingFlow, input, { runId: "ref-onboard-ts-1" });
      const replay = await env.runtime.run(onboardingFlow, input, { runId: "ref-onboard-ts-1" });
      expect(first).toMatchObject({
        status: "completed",
        result: { profile: "EMP-1:Ada Lovelace", equipment: "Assigned MacBook-Pro" },
      });
      expect(replay).toMatchObject({ status: "completed", resumed: true });
      expect(profilePosts).toBe(1);
      expect(equipPosts).toBe(1);
      expect((await getExecutor(env.kernel.services).eventSummary("ref-onboard-ts-1")).model_calls).toBe(0);
    } finally {
      await env.dispose();
      await portal.close();
    }
  }, 60_000);
});
