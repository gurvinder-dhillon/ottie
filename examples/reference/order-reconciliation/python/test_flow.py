# SPDX-License-Identifier: Apache-2.0
"""Reference automation #5 (Python): reconcile web portal orders against a CSV ledger."""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

ORDERS_HTML = """<!doctype html>
<html><body>
  <h1>Order Dashboard</h1>
  <pre id="orders-json">[{"id":"ORD-1","total":100},{"id":"ORD-2","total":250},{"id":"ORD-3","total":75}]</pre>
</body></html>"""


@workflow(id="ref.order-reconciliation.py")
def order_reconciliation(ctx, data):
    page = ctx.web.open(data["portal"])
    portal_orders = ctx.step(
        "read-portal-orders",
        lambda _s: json.loads(page.locator("id=orders-json").text_content()),
        read_only=True,
    )

    def reconcile(_step):
        with open(data["ledgerPath"], newline="", encoding="utf-8") as fh:
            ledger = {row["OrderId"]: int(row["Total"]) for row in csv.DictReader(fh)}
        mismatches = [o["id"] for o in portal_orders if ledger.get(o["id"]) != o["total"]]
        return {"matched": len(portal_orders) - len(mismatches), "mismatches": mismatches}

    return ctx.step("reconcile-ledger", reconcile, read_only=True)


def test_order_reconciliation_python(tmp_path: Path) -> None:
    ledger = tmp_path / "ledger.csv"
    ledger.write_text("OrderId,Total\nORD-1,100\nORD-2,240\nORD-3,75\n", encoding="utf-8")

    with local_portal(lambda h: send_html(h, ORDERS_HTML)) as url:
        with Runtime(project="ref-order-reconciliation", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(
                order_reconciliation,
                {"portal": url, "ledgerPath": str(ledger)},
                run_id="ref-recon-py-1",
            )
            assert isinstance(outcome, Completed)
            assert outcome.result == {"matched": 2, "mismatches": ["ORD-2"]}
            assert all(e.type != "model.called" for e in runtime.events("ref-recon-py-1"))
