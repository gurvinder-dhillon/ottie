# SPDX-License-Identifier: Apache-2.0
"""The Phase 1 exit suite's invoice flow, in Python (PH1-T22 E2, PH1-T01 parity). It mirrors exit.invoice-entry in
../src/healing.ts step for step: same step, selectors and post-condition, so both SDKs must behave the same.

    python invoice_flow.py <project-dir> <fixture-url> <variant> [<variant> ...]

Records the lockfile on the original page (update mode), then runs each variant read-only, and prints one JSON line
per run: {"variant", "runId", "status", "heals": [event types], "strategy"}.
"""

from __future__ import annotations

import json
import os
import sys

from taskwright import Completed, Lockfile, Runtime, workflow


@workflow(id="exit.invoice-entry.py")
def invoice(ctx, data):
    page = ctx.web.open(data["url"])

    def submit(_step):
        page.locator("id=invoice-number").fill(data["invoice"])
        page.locator("role=textbox[name='Amount']").fill("42.00")
        page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        status.wait_for(has_text=data["invoice"])
        return status.text_content()

    # The post-condition decides whether a heal counts (ADR-005 §7).
    return ctx.step("submit-invoice", submit, post_condition=lambda text: data["invoice"] in text)


def main() -> int:
    project, url, *variants = sys.argv[1:]
    with Runtime(project="phase1-exit", environment="exit", cwd=project) as runtime:
        # The lockfile lives in the temporary project, never next to this file in the repository.
        flow_path = os.path.join(project, "invoice_flow.py")

        def run(variant: str, run_id: str, update: bool = False) -> dict[str, object]:
            target = f"{url}?variant={variant}" if variant else url
            lockfile = Lockfile(flow_path=flow_path, update=update)
            outcome = runtime.run(invoice, {"url": target, "invoice": run_id}, run_id=run_id, lockfile=lockfile)
            heals = [e for e in runtime.events(run_id) if e.type == "action.healed" or e.type.startswith("heal.")]
            accepted = next((e.heal_strategy for e in heals if e.type == "heal.accepted"), None)
            return {
                "variant": variant or "original",
                "runId": run_id,
                "status": outcome.status,
                "heals": [str(e.type) for e in heals],
                "strategy": accepted,
                "completed": isinstance(outcome, Completed),
                "error": getattr(outcome, "error", None),
            }

        print(json.dumps(run("", "py-exit-record", update=True)))
        for variant in variants:
            print(json.dumps(run(variant, f"py-exit-{variant}")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
