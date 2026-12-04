# SPDX-License-Identifier: Apache-2.0
"""Reference automation #2 (Python): report-download."""

from __future__ import annotations

import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html, send_text  # noqa: E402

REPORT_HTML = """<!doctype html>
<html><body>
  <h1>Finance Reports</h1>
  <label for="month">Month</label>
  <input id="month" type="text" aria-label="Month" />
  <button id="export-btn" type="button">Generate Report</button>
  <div id="export-status"></div>
  <pre id="csv-preview"></pre>
  <script>
    document.getElementById('export-btn').addEventListener('click', async () => {
      const month = document.getElementById('month').value;
      const res = await fetch('/reports/' + encodeURIComponent(month) + '.csv');
      const text = await res.text();
      document.getElementById('csv-preview').textContent = text;
      document.getElementById('export-status').textContent = 'Ready: ' + month;
    });
  </script>
</body></html>"""

CSV_DATA = "dept,revenue\nengineering,12000\nsales,18500\nsupport,4500\n"


@workflow(id="ref.report-download.py")
def report_download(ctx, data):
    page = ctx.web.open(data["portal"])

    def export_csv(_step):
        page.locator("id=month").fill(data["month"])
        page.locator("role=button[name='Generate Report']").click()
        page.locator("id=export-status").wait_for(has_text=f"Ready: {data['month']}")
        return page.locator("id=csv-preview").text_content()

    csv_text = ctx.step("export-report", export_csv, read_only=True)

    def parse_csv(_step):
        lines = [line for line in csv_text.strip().split()[1:] if line]
        total = sum(int(line.split(",")[1]) for line in lines)
        return {"month": data["month"], "rows": len(lines), "totalRevenue": total}

    return ctx.step("parse-report", parse_csv, read_only=True)


def test_report_download_python(tmp_path: Path) -> None:
    def on_get(h) -> None:
        if h.path == "/reports/2026-04.csv":
            send_text(h, CSV_DATA, content_type="text/csv")
        else:
            send_html(h, REPORT_HTML)

    with local_portal(on_get) as url:
        with Runtime(project="ref-report-download", environment="test", cwd=str(tmp_path)) as runtime:
            outcome = runtime.run(report_download, {"portal": url, "month": "2026-04"}, run_id="ref-report-py-1")
            assert isinstance(outcome, Completed)
            assert outcome.result == {"month": "2026-04", "rows": 3, "totalRevenue": 35000}
            assert all(e.type != "model.called" for e in runtime.events("ref-report-py-1"))
