# SPDX-License-Identifier: Apache-2.0
"""Reference automation #8 (Python): inventory-restock-alert."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

INVENTORY_HTML = """<!doctype html>
<html><body>
  <h1>Warehouse Inventory</h1>
  <pre id="stock-json">[
    {"sku":"BOLT-8","qty":4,"min":10},
    {"sku":"NUT-8","qty":50,"min":10},
    {"sku":"WASHER-8","qty":2,"min":15}
  ]</pre>
  <input id="restock-sku" aria-label="SKU" />
  <input id="restock-qty" aria-label="Quantity" />
  <button id="order-btn" type="button">Submit Restock</button>
  <div id="order-log"></div>
  <script>
    const orders = [];
    document.getElementById('order-btn').addEventListener('click', () => {
      const sku = document.getElementById('restock-sku').value;
      const qty = document.getElementById('restock-qty').value;
      orders.push(sku + ':' + qty);
      document.getElementById('order-log').textContent = orders.join(',');
    });
  </script>
</body></html>"""


@workflow(id="ref.inventory-restock-alert.py")
def inventory_restock(ctx, data):
    page = ctx.web.open(data["portal"])

    def scan(_step):
        items = json.loads(page.locator("id=stock-json").text_content())
        return [{"sku": i["sku"], "orderQty": i["min"] * 2 - i["qty"]} for i in items if i["qty"] < i["min"]]

    low = ctx.step("scan-stock", scan, read_only=True)
    for item in low:

        def order(_step, entry=item):
            page.locator("id=restock-sku").fill(entry["sku"])
            page.locator("id=restock-qty").fill(str(entry["orderQty"]))
            page.locator("role=button[name='Submit Restock']").click()
            page.locator("id=order-log").wait_for(has_text=f"{entry['sku']}:{entry['orderQty']}")
            return True

        ctx.step(f"restock-{item['sku']}", order)
    return {"ordered": low}


def test_inventory_restock_alert_python(tmp_path: Path) -> None:
    with local_portal(lambda h: send_html(h, INVENTORY_HTML)) as url:
        with Runtime(project="ref-inventory-restock-alert", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(inventory_restock, {"portal": url}, run_id="ref-stock-py-1")
            assert isinstance(outcome, Completed)
            assert outcome.result == {
                "ordered": [
                    {"sku": "BOLT-8", "orderQty": 16},
                    {"sku": "WASHER-8", "orderQty": 28},
                ]
            }
            assert all(e.type != "model.called" for e in runtime.events("ref-stock-py-1"))
