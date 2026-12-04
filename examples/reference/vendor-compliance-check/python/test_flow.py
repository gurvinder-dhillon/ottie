# SPDX-License-Identifier: Apache-2.0
"""Reference automation #7 (Python): vendor-compliance-check."""

from __future__ import annotations

import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

REGISTRY_HTML = """<!doctype html>
<html><body>
  <h1>Vendor Registry</h1>
  <input id="vendor-tax-id" aria-label="Vendor Tax ID" />
  <button id="lookup-btn" type="button">Check Status</button>
  <div id="lookup-result"></div>
  <script>
    const DB = { "TAX-100": "ACTIVE", "TAX-200": "EXPIRED", "TAX-300": "ACTIVE" };
    document.getElementById('lookup-btn').addEventListener('click', () => {
      const id = document.getElementById('vendor-tax-id').value;
      document.getElementById('lookup-result').textContent = id + ':' + (DB[id] || 'UNKNOWN');
    });
  </script>
</body></html>"""


@workflow(id="ref.vendor-compliance-check.py")
def vendor_compliance(ctx, data):
    page = ctx.web.open(data["portal"])
    statuses: dict[str, str] = {}
    for tax_id in data["taxIds"]:

        def lookup(_step, tid=tax_id):
            page.locator("id=vendor-tax-id").fill(tid)
            page.locator("role=button[name='Check Status']").click()
            res = page.locator("id=lookup-result")
            res.wait_for(has_text=f"{tid}:")
            return res.text_content().split(":")[1]

        statuses[tax_id] = ctx.step(f"lookup-{tax_id}", lookup, read_only=True)
    return {
        "statuses": statuses,
        "nonCompliant": [k for k, v in statuses.items() if v != "ACTIVE"],
    }


def test_vendor_compliance_check_python(tmp_path: Path) -> None:
    with local_portal(lambda h: send_html(h, REGISTRY_HTML)) as url:
        with Runtime(project="ref-vendor-compliance-check", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(
                vendor_compliance,
                {"portal": url, "taxIds": ["TAX-100", "TAX-200", "TAX-300"]},
                run_id="ref-vendor-py-1",
            )
            assert isinstance(outcome, Completed)
            assert outcome.result == {
                "statuses": {"TAX-100": "ACTIVE", "TAX-200": "EXPIRED", "TAX-300": "ACTIVE"},
                "nonCompliant": ["TAX-200"],
            }
            assert all(e.type != "model.called" for e in runtime.events("ref-vendor-py-1"))
