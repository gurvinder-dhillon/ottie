# SPDX-License-Identifier: Apache-2.0
"""Reference automation #10 (Python): paginated audit-log-archive with SHA-256 verification."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

AUDIT_HTML = """<!doctype html>
<html><body>
  <h1>Audit Logs</h1>
  <div id="page-num">Page 1 of 3</div>
  <pre id="page-rows">["evt-1","evt-2"]</pre>
  <button id="next-page" type="button">Next Page</button>
  <script>
    const PAGES = [["evt-1","evt-2"],["evt-3","evt-4"],["evt-5"]];
    let idx = 0;
    document.getElementById('next-page').addEventListener('click', () => {
      if (idx < PAGES.length - 1) {
        idx += 1;
        document.getElementById('page-num').textContent = 'Page ' + (idx + 1) + ' of ' + PAGES.length;
        document.getElementById('page-rows').textContent = JSON.stringify(PAGES[idx]);
      }
    });
  </script>
</body></html>"""


@workflow(id="ref.audit-log-archive.py")
def audit_log_archive(ctx, data):
    page = ctx.web.open(data["portal"])
    total_pages = data["totalPages"]
    collected: list[str] = []
    for p in range(1, total_pages + 1):

        def read_page(_step, page_num=p):
            page.locator("id=page-num").wait_for(has_text=f"Page {page_num} of {total_pages}")
            entries = json.loads(page.locator("id=page-rows").text_content())
            if page_num < total_pages:
                page.locator("role=button[name='Next Page']").click()
            return entries

        collected.extend(ctx.step(f"read-page-{p}", read_page, read_only=True))
    digest = hashlib.sha256("\n".join(collected).encode("utf-8")).hexdigest()
    return {"count": len(collected), "entries": collected, "sha256": digest}


def test_audit_log_archive_python(tmp_path: Path) -> None:
    expected_hash = hashlib.sha256(b"evt-1\nevt-2\nevt-3\nevt-4\nevt-5").hexdigest()
    with local_portal(lambda h: send_html(h, AUDIT_HTML)) as url:
        with Runtime(project="ref-audit-log-archive", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(audit_log_archive, {"portal": url, "totalPages": 3}, run_id="ref-audit-py-1")
            assert isinstance(outcome, Completed)
            assert outcome.result == {
                "count": 5,
                "entries": ["evt-1", "evt-2", "evt-3", "evt-4", "evt-5"],
                "sha256": expected_hash,
            }
            assert all(e.type != "model.called" for e in runtime.events("ref-audit-py-1"))
