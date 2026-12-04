# SPDX-License-Identifier: Apache-2.0
"""Reference automation #4 (Python): expense-approval with threshold policy and post-condition."""

from __future__ import annotations

import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

EXPENSE_HTML = """<!doctype html>
<html><body>
  <h1>Expense Portal</h1>
  <input id="claim-id" aria-label="Claim ID" />
  <input id="claim-amount" aria-label="Claim Amount" />
  <input id="approver-code" aria-label="Approver Code" />
  <button id="submit-claim" type="button">Submit Expense</button>
  <div id="claim-status"></div>
  <script>
    document.getElementById('submit-claim').addEventListener('click', () => {
      const id = document.getElementById('claim-id').value;
      const code = document.getElementById('approver-code').value;
      document.getElementById('claim-status').textContent = 'Approved ' + id + ' (' + code + ')';
    });
  </script>
</body></html>"""


@workflow(id="ref.expense-approval.py")
def expense_approval(ctx, data):
    def check_policy(_step):
        if data["amount"] > 500:
            code = data.get("approverCode")
            if not code:
                raise ValueError("manager approval code required above $500")
            return code
        return "AUTO-OK"

    approval_code = ctx.step("manager-approval", check_policy, read_only=True)
    page = ctx.web.open(data["portal"])

    def submit(_step):
        page.locator("id=claim-id").fill(data["claimId"])
        page.locator("id=claim-amount").fill(str(data["amount"]))
        page.locator("id=approver-code").fill(approval_code)
        page.locator("role=button[name='Submit Expense']").click()
        status = page.locator("id=claim-status")
        status.wait_for(has_text=data["claimId"])
        return {"status": status.text_content(), "approvalCode": approval_code}

    return ctx.step("submit-expense", submit, post_condition=lambda r: data["claimId"] in r["status"])


def test_expense_approval_python(tmp_path: Path) -> None:
    with local_portal(lambda h: send_html(h, EXPENSE_HTML)) as url:
        with Runtime(project="ref-expense-approval", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(
                expense_approval,
                {"portal": url, "claimId": "EXP-901", "amount": 750, "approverCode": "MGR-42"},
                run_id="ref-exp-py-1",
            )
            assert isinstance(outcome, Completed)
            assert outcome.result == {"status": "Approved EXP-901 (MGR-42)", "approvalCode": "MGR-42"}
            assert all(e.type != "model.called" for e in runtime.events("ref-exp-py-1"))
