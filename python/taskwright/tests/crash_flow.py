# SPDX-License-Identifier: Apache-2.0
"""A flow run as its own process by the crash test: it submits the invoice and, with CRASH=1, dies by SIGKILL right
after the submission went through and before the step was journaled. Prints the outcome as one JSON line."""

from __future__ import annotations

import json
import os
import signal
import sys

from taskwright import Runtime, secrets, workflow


@workflow(id="python.crash-invoice")
def invoice(ctx, data):
    page = ctx.web.open(data["url"])

    def submit(_step):
        page.locator("id=invoice-number").fill(data["invoice"])
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        status.wait_for(has_text=data["invoice"])
        if os.environ.get("CRASH") == "1":
            os.kill(os.getpid(), signal.SIGKILL)
        return status.text_content()

    # Unprotected and state-changing: interrupted, it must pause the run, never submit again (ADR-004).
    return ctx.step("submit", submit, retry="never")


if __name__ == "__main__":
    project, url, invoice_number = sys.argv[1:4]
    with Runtime(project="python-crash", cwd=project) as runtime:
        outcome = runtime.run(invoice, {"url": url, "invoice": invoice_number}, run_id="crash-1")
    print(json.dumps({"status": outcome.status, **{k: v for k, v in vars(outcome).items() if k != "status"}}))
