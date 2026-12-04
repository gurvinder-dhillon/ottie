# SPDX-License-Identifier: Apache-2.0
"""Reference automation #9 (Python): payroll-batch-submission with idempotency_key."""

from __future__ import annotations

import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

PAYROLL_HTML = """<!doctype html>
<html><body>
  <h1>Payroll Portal</h1>
  <input id="batch-id" aria-label="Batch ID" />
  <input id="idem-key" aria-label="Idempotency Key" />
  <input id="batch-total" aria-label="Batch Total" />
  <button id="run-payroll" type="button">Submit Payroll</button>
  <div id="payroll-status"></div>
  <script>
    const seen = new Set();
    document.getElementById('run-payroll').addEventListener('click', () => {
      const batch = document.getElementById('batch-id').value;
      const key = document.getElementById('idem-key').value;
      const total = document.getElementById('batch-total').value;
      const dup = seen.has(key);
      seen.add(key);
      document.getElementById('payroll-status').textContent = (dup ? 'DEDUP ' : 'PAID ') + batch + ':' + total;
    });
  </script>
</body></html>"""


@workflow(id="ref.payroll-batch-submission.py")
def payroll_batch(ctx, data):
    page = ctx.web.open(data["portal"])

    def submit(step):
        page.locator("id=batch-id").fill(data["batchId"])
        page.locator("id=idem-key").fill(step.idempotency_key or data["batchId"])
        page.locator("id=batch-total").fill(data["total"])
        page.locator("role=button[name='Submit Payroll']").click()
        status = page.locator("id=payroll-status")
        status.wait_for(has_text=data["batchId"])
        return {"receipt": status.text_content()}

    return ctx.step("submit-batch", submit, idempotency_key=f"payroll-{data['batchId']}")


def test_payroll_batch_submission_python(tmp_path: Path) -> None:
    with local_portal(lambda h: send_html(h, PAYROLL_HTML)) as url:
        with Runtime(project="ref-payroll-batch-submission", environment="test", cwd=str(tmp_path)) as runtime:
            payload = {"portal": url, "batchId": "PAY-2026-04", "total": "48200.00"}
            first = runtime.run(payroll_batch, payload, run_id="ref-pay-py-1")
            replay = runtime.run(payroll_batch, payload, run_id="ref-pay-py-1")
            assert isinstance(first, Completed)
            assert isinstance(replay, Completed)
            assert first.result == {"receipt": "PAID PAY-2026-04:48200.00"}
            assert all(e.type != "model.called" for e in runtime.events("ref-pay-py-1"))
