# SPDX-License-Identifier: Apache-2.0
"""Reference automation #6 (Python): customer-ticket-triage."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

QUEUE_HTML = """<!doctype html>
<html><body>
  <h1>Support Queue</h1>
  <input id="ticket-id" aria-label="Ticket ID" />
  <input id="assignee" aria-label="Assignee" />
  <button id="assign-btn" type="button">Assign Ticket</button>
  <div id="queue-status"></div>
  <pre id="open-tickets">[
    {"id":"TKT-10","priority":"high"},
    {"id":"TKT-11","priority":"low"},
    {"id":"TKT-12","priority":"high"}
  ]</pre>
  <script>
    const assigned = [];
    document.getElementById('assign-btn').addEventListener('click', () => {
      const id = document.getElementById('ticket-id').value;
      const who = document.getElementById('assignee').value;
      assigned.push(id + '->' + who);
      document.getElementById('queue-status').textContent = assigned.join(',');
    });
  </script>
</body></html>"""


@workflow(id="ref.customer-ticket-triage.py")
def ticket_triage(ctx, data):
    page = ctx.web.open(data["portal"])

    def read_queue(_step):
        tickets = json.loads(page.locator("id=open-tickets").text_content())
        return [t["id"] for t in tickets if t["priority"] == "high"]

    high = ctx.step("read-queue", read_queue, read_only=True)
    for ticket_id in high:

        def assign(_step, tid=ticket_id):
            page.locator("id=ticket-id").fill(tid)
            page.locator("id=assignee").fill(data["onCall"])
            page.locator("role=button[name='Assign Ticket']").click()
            status = page.locator("id=queue-status")
            status.wait_for(has_text=f"{tid}->{data['onCall']}")
            return tid

        ctx.step(f"assign-{ticket_id}", assign)
    return {"assigned": high}


def test_customer_ticket_triage_python(tmp_path: Path) -> None:
    with local_portal(lambda h: send_html(h, QUEUE_HTML)) as url:
        with Runtime(project="ref-customer-ticket-triage", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(
                ticket_triage,
                {"portal": url, "onCall": "tier2-oncall"},
                run_id="ref-triage-py-1",
            )
            assert isinstance(outcome, Completed)
            assert outcome.result == {"assigned": ["TKT-10", "TKT-12"]}
            assert all(e.type != "model.called" for e in runtime.events("ref-triage-py-1"))
