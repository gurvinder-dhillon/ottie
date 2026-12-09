# SPDX-License-Identifier: Apache-2.0
"""Function-style steps (#232) on the real kernel: the web fixture in Chromium, and the ADR-004 contract suite.

Ported from packages/sdk-ts/src/steps.crash.test.ts. Needs the kernel built (``pnpm build``) and, for the web test,
Chromium (Playwright). CI runs these with OTTIE_REQUIRE_KERNEL=1, so they cannot silently skip there.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from ottie import Completed, KernelProcess, Runtime, secret, step, web, workflow

from .conftest import REPO
from .test_kernel import SECRET, Recording


@step("submit", retry="never", post_condition=lambda text, _page, data: data["invoice"] in text)
def submit(page, data):
    page.locator("id=invoice-number").fill(data["invoice"])
    page.locator("id=invoice-amount").fill("12.50")
    page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"))
    page.locator("role=button[name='Submit Invoice']").click()
    status = page.locator("id=submission-status")
    status.wait_for(has_text=data["invoice"])
    return status.text_content()


@step("checkpoint", read_only=True)
def checkpoint(confirmation):
    return confirmation.split(" (")[0]


@workflow("python.steps-invoice", version="1.0.0")
def invoice(data):
    return checkpoint(submit(web.open(data["url"]), data))


def test_a_function_style_flow_submits_the_web_fixture_and_a_rerun_replays(
    project: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)  # the kernel (a child process) reads it, not the flow
    recording = Recording(KernelProcess(cwd=project))
    data = {"url": web_fixture.url, "invoice": "INV-PY-STEPS"}
    with Runtime(project="python-steps", environment="test", transport=recording) as runtime:
        outcome = runtime.run(invoice, data, run_id="py-steps")
        assert isinstance(outcome, Completed), outcome
        assert "INV-PY-STEPS" in outcome.result
        events = runtime.events("py-steps")
        assert runtime.run(invoice, data, run_id="py-steps") == Completed("py-steps", outcome.result, True)

    submitted = [s for s in web_fixture.submissions() if s["invoiceNumber"] == "INV-PY-STEPS"]
    assert len(submitted) == 1 and submitted[0]["apiSecret"] == SECRET
    steps = [e.step for e in events if e.type == "step.completed"]
    assert steps == ["$input", "submit", "checkpoint"]
    actions = [e for e in events if e.type == "action.completed"]
    assert {e.action for e in actions} >= {"fill", "click", "waitFor", "read"}
    assert all(e.step == "submit" for e in actions)
    # Code locations point at the step's own lines in this file, not at the SDK's wrapper.
    assert all("test_steps_kernel.py:" in (e.location or "") for e in actions), [e.location for e in actions]
    assert SECRET not in "".join(recording.replies)  # no secret value ever reached Python


def test_function_style_steps_pass_the_adr_004_crash_test_strict(kernel_env: Path) -> None:
    """Every step x every crash point: SIGKILL, restart, run again, and check the external system's side effects."""
    crash_test = REPO / "packages" / "journal" / "contract" / "crash-test.mjs"
    runner = Path(__file__).parent / "steps_contract_runner.mjs"
    done = subprocess.run(
        ["node", str(crash_test), str(runner), "python-steps"],
        env={**os.environ, "OTTIE_PYTHON": sys.executable},
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    lines = [line for line in done.stdout.splitlines() if line.startswith(("PASS ", "FAIL "))]
    assert done.returncode == 0, done.stdout + done.stderr
    assert [line for line in lines if line.startswith("FAIL")] == []
    assert len(lines) == 21  # the no-crash baseline and 5 steps x 4 crash points
