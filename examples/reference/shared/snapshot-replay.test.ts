// SPDX-License-Identifier: Apache-2.0
// Verifies `taskwright test --snapshot` replays a reference flow against recorded snapshots with zero browser launches (PH1-T16).

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runFlowSnapshotTest } from "@taskwright/cli";
import { invoiceEntryFlow } from "../invoice-entry/ts/flow.js";

const here = dirname(fileURLToPath(import.meta.url));
const referenceDir = resolve(here, "..");

describe("Reference automations snapshot replay via taskwright test (PH1-T16)", () => {
  it("runs invoiceEntryFlow against recorded web-portal.snapshot.json without launching Chromium", async () => {
    const SECRET = "tw-ref-snapshot-secret-4f10";
    const res = await runFlowSnapshotTest({
      cwd: referenceDir,
      flow: invoiceEntryFlow,
      snapshotPath: "shared/web-portal.snapshot.json",
      input: { portal: "http://127.0.0.1:4100", invoice: "INV-SNAP-1001", amount: "245.00" },
      secrets: { PORTAL_API_SECRET: SECRET },
      expectedResult: { confirmation: "Submitted: INV-SNAP-1001 (245.00)" },
    });

    expect(res.ok, res.error).toBe(true);
    expect(res.flowId).toBe("ref.invoice-entry");
    expect(res.modelCalls).toBe(0);
    expect(JSON.stringify(res)).not.toContain(SECRET);
  });
});
