# SPDX-License-Identifier: Apache-2.0
"""Reference automation #3 (Python): multi-step employee onboarding with durable replay."""

from __future__ import annotations

import sys
from pathlib import Path

from taskwright import Completed, Runtime, workflow

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from py_harness import local_portal, send_html  # noqa: E402

HR_HTML = """<!doctype html>
<html><body>
  <h1>HR Onboarding</h1>
  <input id="emp-name" aria-label="Full Name" />
  <input id="emp-dept" aria-label="Department" />
  <button id="create-profile" type="button">Create Profile</button>
  <div id="profile-id"></div>
  <input id="laptop-model" aria-label="Laptop Model" />
  <button id="assign-equip" type="button">Assign Equipment</button>
  <div id="equip-status"></div>
  <script>
    let seq = 0;
    document.getElementById('create-profile').addEventListener('click', async () => {
      seq += 1;
      const name = document.getElementById('emp-name').value;
      await fetch('/api/profile', { method: 'POST', body: name });
      document.getElementById('profile-id').textContent = 'EMP-' + seq + ':' + name;
    });
    document.getElementById('assign-equip').addEventListener('click', async () => {
      const model = document.getElementById('laptop-model').value;
      await fetch('/api/equip', { method: 'POST', body: model });
      document.getElementById('equip-status').textContent = 'Assigned ' + model;
    });
  </script>
</body></html>"""


@workflow(id="ref.employee-onboarding.py")
def onboarding(ctx, data):
    page = ctx.web.open(data["portal"])

    def create_profile(_step):
        page.locator("id=emp-name").fill(data["name"])
        page.locator("id=emp-dept").fill(data["dept"])
        page.locator("role=button[name='Create Profile']").click()
        badge = page.locator("id=profile-id")
        badge.wait_for(has_text=data["name"])
        return badge.text_content()

    def assign_equip(_step):
        page.locator("id=laptop-model").fill(data["laptop"])
        page.locator("role=button[name='Assign Equipment']").click()
        status = page.locator("id=equip-status")
        status.wait_for(has_text=data["laptop"])
        return status.text_content()

    profile = ctx.step("create-profile", create_profile)
    equipment = ctx.step("assign-equipment", assign_equip)
    return {"profile": profile, "equipment": equipment}


def test_employee_onboarding_python(tmp_path: Path) -> None:
    counts = {"profile": 0, "equip": 0}

    def on_post(h) -> None:
        if h.path == "/api/profile":
            counts["profile"] += 1
        elif h.path == "/api/equip":
            counts["equip"] += 1
        send_html(h, "ok")

    with local_portal(lambda h: send_html(h, HR_HTML), on_post) as url:
        with Runtime(project="ref-employee-onboarding", environment="test", cwd=str(tmp_path)) as runtime:
            payload = {"portal": url, "name": "Ada Lovelace", "dept": "Engineering", "laptop": "MacBook-Pro"}
            first = runtime.run(onboarding, payload, run_id="ref-onboard-py-1")
            replay = runtime.run(onboarding, payload, run_id="ref-onboard-py-1")
            assert isinstance(first, Completed)
            assert isinstance(replay, Completed)
            assert first.result == {"profile": "EMP-1:Ada Lovelace", "equipment": "Assigned MacBook-Pro"}
            assert counts == {"profile": 1, "equip": 1}
            assert all(e.type != "model.called" for e in runtime.events("ref-onboard-py-1"))
