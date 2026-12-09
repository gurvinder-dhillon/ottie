# SPDX-License-Identifier: Apache-2.0
"""The Python SDK on the real kernel (PH1-T01): a Chromium page on the web fixture, driven from Python.

Needs the kernel built (``pnpm build``) and Chromium (Playwright). CI runs these in the ci job's browser steps with
OTTIE_REQUIRE_KERNEL=1, so they cannot silently skip there.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from ottie import Completed, KernelProcess, LocatorTimeoutError, Paused, Runtime, secret, secrets, step, web, workflow

SECRET = "tw-python-secret-6b1f0e"


class Recording:
    """Wraps the kernel process and keeps every reply, so a test can prove no secret value ever came back."""

    def __init__(self, inner: KernelProcess) -> None:
        self.inner = inner
        self.replies: list[str] = []

    def request(self, method: str, params: dict[str, Any]) -> Any:
        try:
            result = self.inner.request(method, params)
        except Exception as error:
            self.replies.append(str(error))
            raise
        self.replies.append(json.dumps(result))
        return result

    def close(self) -> None:
        self.inner.close()


@workflow(id="python.invoice", version="1.0.0")
def invoice(ctx, data):
    page = ctx.web.open(data["url"])

    def submit(_step):
        page.locator("id=invoice-number").fill(data["invoice"])
        page.locator("id=invoice-amount").fill("12.50")
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        status.wait_for(has_text=data["invoice"])
        return status.text_content()

    return ctx.step("submit", submit, retry="never", post_condition=lambda text: data["invoice"] in text)


def test_a_python_flow_fills_and_submits_the_web_fixture_with_a_secret_it_never_sees(
    project: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)  # the kernel (a child process) reads it, not the flow
    recording = Recording(KernelProcess(cwd=project))
    with Runtime(project="python-sdk", environment="test", transport=recording) as runtime:
        outcome = runtime.run(invoice, {"url": web_fixture.url, "invoice": "INV-PY-1"}, run_id="py-1")
        assert isinstance(outcome, Completed), outcome
        assert "INV-PY-1" in outcome.result
        events = runtime.events("py-1")
        # A finished run replays: same result, no second submission.
        again = runtime.run(invoice, {"url": web_fixture.url, "invoice": "INV-PY-1"}, run_id="py-1")
        assert again == Completed("py-1", outcome.result, True)

    submitted = [s for s in web_fixture.submissions() if s["invoiceNumber"] == "INV-PY-1"]
    assert len(submitted) == 1 and submitted[0]["apiSecret"] == SECRET and submitted[0]["amount"] == "12.50"
    # Events come back as protocol models generated from the JSON Schemas (RunEvent).
    actions = [e for e in events if e.type == "action.completed"]
    assert {e.action for e in actions} >= {"fill", "click", "waitFor", "read"}
    assert all(e.step == "submit" for e in actions)
    assert all("test_kernel.py:" in (e.location or "") for e in actions)
    assert events[0].project == "python-sdk" and events[0].flow_id == "python.invoice"
    assert SECRET not in "".join(recording.replies)  # no secret value ever reached Python


def test_a_python_run_killed_after_submitting_resumes_without_submitting_again(project: Path, web_fixture: Any) -> None:
    script = Path(__file__).parent / "crash_flow.py"
    env = {**os.environ, "PORTAL_API_SECRET": SECRET}

    def run(crash: bool) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(script), str(project), web_fixture.url, "INV-PY-CRASH"],
            env={**env, "CRASH": "1" if crash else "0"},
            capture_output=True,
            text=True,
            timeout=120,
        )

    first = run(crash=True)
    assert first.returncode == -9, first.stderr  # SIGKILL, mid-step
    second = run(crash=False)
    assert second.returncode == 0, second.stderr
    outcome = json.loads(second.stdout.strip().splitlines()[-1])
    assert outcome["status"] == "paused" and outcome["step"] == "submit"
    assert len([s for s in web_fixture.submissions() if s["invoiceNumber"] == "INV-PY-CRASH"]) == 1
    assert Paused  # exported


def test_locator_errors_are_typed_and_masked(project: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)

    @workflow(id="python.errors")
    def errors(ctx, data):
        page = ctx.web.open(data["url"])

        def fill_then_fail(_step):
            page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
            try:
                page.locator(f"role=button[name='{SECRET}']").click(timeout_ms=200)
            except LocatorTimeoutError as error:
                return {"code": error.code, "message": str(error)}
            return {"code": "none", "message": ""}

        return ctx.step("errors", fill_then_fail, read_only=True)

    with Runtime(cwd=project) as runtime:
        outcome = runtime.run(errors, {"url": web_fixture.url}, run_id="py-errors")
    assert isinstance(outcome, Completed), outcome
    assert outcome.result["code"] == "LOCATOR_TIMEOUT"
    assert "timed out" in outcome.result["message"] and SECRET not in outcome.result["message"]


@workflow(id="python.async-invoice", version="1.0.0")
async def async_invoice(ctx, data):
    page = await ctx.web.open(data["url"])

    async def submit(_step):
        await page.locator("id=invoice-number").fill(data["invoice"])
        await page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        await page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        await status.wait_for(has_text=data["invoice"])
        return await status.text_content()

    return await ctx.step("submit", submit, retry="never")


def test_two_async_runtimes_run_flows_concurrently_on_their_own_kernels(
    project: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio

    from ottie import AsyncRuntime

    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)

    async def one(invoice_number: str) -> Any:
        async with AsyncRuntime(project="python-async", cwd=project) as runtime:
            outcome = await runtime.run(
                async_invoice, {"url": web_fixture.url, "invoice": invoice_number}, run_id=invoice_number
            )
            return outcome, await runtime.events(invoice_number)

    async def main() -> list[Any]:
        return list(await asyncio.gather(one("INV-ASYNC-1"), one("INV-ASYNC-2")))

    results = asyncio.run(main())
    for (outcome, events), number in zip(results, ["INV-ASYNC-1", "INV-ASYNC-2"], strict=True):
        assert isinstance(outcome, Completed), outcome
        assert number in outcome.result
        assert any(e.type == "action.completed" and e.action == "fill" for e in events)
    submitted = {s["invoiceNumber"] for s in web_fixture.submissions()}
    assert {"INV-ASYNC-1", "INV-ASYNC-2"} <= submitted


# Function-style steps (#232): the same flow with @step and @workflow("id"), no ctx.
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
def steps_invoice(data):
    return checkpoint(submit(web.open(data["url"]), data))


def test_a_function_style_flow_submits_the_web_fixture_and_a_rerun_replays(
    project: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)  # the kernel (a child process) reads it, not the flow
    recording = Recording(KernelProcess(cwd=project))
    data = {"url": web_fixture.url, "invoice": "INV-PY-STEPS"}
    with Runtime(project="python-steps", environment="test", transport=recording) as runtime:
        outcome = runtime.run(steps_invoice, data, run_id="py-steps")
        assert isinstance(outcome, Completed), outcome
        assert "INV-PY-STEPS" in outcome.result
        events = runtime.events("py-steps")
        assert runtime.run(steps_invoice, data, run_id="py-steps") == Completed("py-steps", outcome.result, True)

    submitted = [s for s in web_fixture.submissions() if s["invoiceNumber"] == "INV-PY-STEPS"]
    assert len(submitted) == 1 and submitted[0]["apiSecret"] == SECRET
    steps = [e.step for e in events if e.type == "step.completed"]
    assert steps == ["$input", "submit", "checkpoint"]
    actions = [e for e in events if e.type == "action.completed"]
    assert {e.action for e in actions} >= {"fill", "click", "waitFor", "read"}
    assert all(e.step == "submit" for e in actions)
    # Code locations point at the step's own lines in this file, not at the SDK's wrapper.
    assert all("test_kernel.py:" in (e.location or "") for e in actions), [e.location for e in actions]
    assert SECRET not in "".join(recording.replies)  # no secret value ever reached Python
