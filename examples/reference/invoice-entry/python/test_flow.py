# SPDX-License-Identifier: Apache-2.0
"""Reference automation #1 (Python): invoice-entry against a local invoice portal."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from taskwright import Completed, Runtime, secrets, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

INVOICE_HTML = """<!doctype html>
<html><body>
  <h1>Invoice Portal</h1>
  <label for="invoice-number">Invoice Number</label>
  <input id="invoice-number" type="text" />
  <label for="amount">Amount</label>
  <input id="amount" type="text" aria-label="Amount" />
  <label for="api-secret">API Secret</label>
  <input id="api-secret" type="password" />
  <button id="submit-btn" type="button">Submit Invoice</button>
  <div id="submission-status"></div>
  <script>
    document.getElementById('submit-btn').addEventListener('click', async () => {
      const payload = {
        invoiceNumber: document.getElementById('invoice-number').value,
        amount: document.getElementById('amount').value,
        apiSecret: document.getElementById('api-secret').value,
      };
      await fetch('/submit', { method: 'POST', body: JSON.stringify(payload) });
      document.getElementById('submission-status').textContent = 'Recorded ' + payload.invoiceNumber;
    });
  </script>
</body></html>"""


@workflow(id="ref.invoice-entry.py")
def invoice_entry(ctx, data):
    page = ctx.web.open(data["portal"])

    def submit(_step):
        page.locator("id=invoice-number").fill(data["invoice"])
        page.locator("role=textbox[name='Amount']").fill(data["amount"])
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        status.wait_for(has_text=data["invoice"])
        return {"confirmation": status.text_content()}

    return ctx.step("submit-invoice", submit, post_condition=lambda r: data["invoice"] in r["confirmation"])


def test_invoice_entry_python(tmp_path: Path, monkeypatch) -> None:
    secret = "tw-ref-invoice-py-secret-7a1c"
    monkeypatch.setenv("PORTAL_API_SECRET", secret)
    submissions: list[dict[str, str]] = []

    def on_get(h) -> None:
        send_html(h, INVOICE_HTML)

    def on_post(h) -> None:
        length = int(h.headers.get("Content-Length", "0"))
        submissions.append(json.loads(h.rfile.read(length).decode("utf-8")))
        send_html(h, "ok")

    with local_portal(on_get, on_post) as url:
        with Runtime(project="ref-invoice-entry", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(
                invoice_entry,
                {"portal": url, "invoice": "INV-REF-PY-1", "amount": "245.00"},
                run_id="ref-inv-py-1",
            )
            assert isinstance(outcome, Completed)
            assert "INV-REF-PY-1" in outcome.result["confirmation"]
            assert secret not in outcome.result["confirmation"]
            assert submissions == [{"invoiceNumber": "INV-REF-PY-1", "amount": "245.00", "apiSecret": secret}]
            events = runtime.events("ref-inv-py-1")
            assert all(e.type != "model.called" for e in events)
            assert secret not in json.dumps([e.model_dump() for e in events])
