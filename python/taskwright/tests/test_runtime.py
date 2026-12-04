# SPDX-License-Identifier: Apache-2.0
"""The client side of the run loop (PH1-T01), against a scripted kernel: no Node, no browser.

The journal's decisions (replay, run, probe, pause) are the kernel's job and are tested there (ADR-004 contract
suite); these tests check that the Python SDK acts on each decision exactly as the TypeScript runtime does.
"""

from __future__ import annotations

import re
from typing import Any

import pytest
from taskwright import (
    Completed,
    Failed,
    InputMismatchError,
    InputValidationError,
    Paused,
    Runtime,
    secrets,
    workflow,
)


class ScriptedKernel:
    """Answers kernel requests from a script of step decisions, and records every request."""

    def __init__(self, decisions: dict[str, dict[str, Any]] | None = None, run_status: str = "running") -> None:
        self.decisions = decisions or {}
        self.run_status = run_status
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.closed = False
        self._targets = 0

    def request(self, method: str, params: dict[str, Any]) -> Any:
        self.calls.append((method, params))
        if method == "journal/runBegin":
            return {"status": self.run_status, "resumed": False, "result": "old", "pausedStep": "x", "reason": "r"}
        if method == "journal/stepBegin":
            return self.decisions.get(params["name"], {"decision": "run", "attempt": 1})
        if method == "journal/stepProbed":
            return (
                {"decision": "replay", "result": params["result"]}
                if params["done"]
                else {"decision": "run", "attempt": 2}
            )
        if method == "target/openWeb":
            self._targets += 1
            return {"targetId": f"t{self._targets}", "kind": "web"}
        if method == "locator/textContent":
            return {"text": "Recorded #1"}
        if method == "locator/perform":
            return {}
        return {"ok": True}

    def close(self) -> None:
        self.closed = True

    def methods(self) -> list[str]:
        return [m for m, _ in self.calls]

    def params(self, method: str) -> list[dict[str, Any]]:
        return [p for m, p in self.calls if m == method]


def runtime(kernel: ScriptedKernel) -> Runtime:
    return Runtime(project="acme", environment="test", transport=kernel)


ran: list[str] = []


@workflow(id="t.flow", version="1.2.0")
def flow(ctx, data):
    def body(step):
        ran.append(f"body attempt {step.attempt}")
        return {"n": data["n"] * 2}

    return ctx.step("double", body, idempotency_key=f"k-{data['n']}")


def setup_function() -> None:
    ran.clear()


def test_runs_a_flow_journaling_its_input_and_steps_with_identity() -> None:
    kernel = ScriptedKernel()
    outcome = runtime(kernel).run(flow, {"n": 2}, run_id="r1", trigger="test", trigger_id="t-1")
    assert outcome == Completed("r1", {"n": 4}, False)
    begin = kernel.params("journal/runBegin")[0]
    assert begin["identity"]["flow"] == {"id": "t.flow", "version": "1.2.0"}
    assert begin["identity"]["trigger"] == {"kind": "test", "id": "t-1"}
    steps = kernel.params("journal/stepBegin")
    assert [(s["seq"], s["name"]) for s in steps] == [(0, "$input"), (1, "double")]
    assert steps[0]["policy"] == {"readOnly": True}
    assert steps[1]["policy"] == {"idempotencyKey": "k-2"}
    assert kernel.params("journal/runEnd")[-1]["outcome"] == {"status": "completed", "result": {"n": 4}}


def test_a_replayed_step_returns_its_journaled_result_without_running() -> None:
    kernel = ScriptedKernel(
        {"$input": {"decision": "replay", "result": {"n": 2}}, "double": {"decision": "replay", "result": {"n": 4}}}
    )
    assert runtime(kernel).run(flow, {"n": 2}, run_id="r1") == Completed("r1", {"n": 4}, False)
    assert ran == []
    assert "journal/stepComplete" not in kernel.methods()


def test_a_finished_run_returns_at_once() -> None:
    assert runtime(ScriptedKernel(run_status="completed")).run(flow, {"n": 2}, run_id="r1") == Completed(
        "r1", "old", True
    )
    assert runtime(ScriptedKernel(run_status="paused")).run(flow, {"n": 2}, run_id="r1") == Paused("r1", "x", "r", True)


def test_a_paused_step_pauses_the_run_without_ending_it() -> None:
    kernel = ScriptedKernel({"double": {"decision": "pause", "reason": "interrupted, no check"}})
    assert runtime(kernel).run(flow, {"n": 2}, run_id="r1") == Paused("r1", "double", "interrupted, no check", False)
    assert ran == []
    assert "journal/runEnd" not in kernel.methods()  # the kernel recorded the pause itself


def test_a_probe_runs_the_check_and_replays_what_it_reports() -> None:
    @workflow(id="t.probe")
    def probing(ctx, _data):
        return ctx.step("submit", lambda _s: ran.append("submitted") or "new", check=lambda: "already submitted")

    kernel = ScriptedKernel({"submit": {"decision": "probe"}})
    assert runtime(kernel).run(probing, {}, run_id="r1") == Completed("r1", "already submitted", False)
    assert ran == []
    assert kernel.params("journal/stepProbed")[0] == {
        "runId": "r1",
        "name": "submit",
        "done": True,
        "result": "already submitted",
    }
    assert kernel.params("journal/stepBegin")[1]["policy"] == {"check": True}


def test_a_probe_that_finds_nothing_runs_the_body() -> None:
    @workflow(id="t.probe2")
    def probing(ctx, _data):
        return ctx.step("submit", lambda s: f"attempt {s.attempt}", check=lambda: None)

    kernel = ScriptedKernel({"submit": {"decision": "probe"}})
    assert runtime(kernel).run(probing, {}, run_id="r1") == Completed("r1", "attempt 2", False)


def test_a_failing_step_is_recorded_and_fails_the_run_at_that_step() -> None:
    @workflow(id="t.fail")
    def failing(ctx, _data):
        ctx.step("ok", lambda _s: 1, read_only=True)
        return ctx.step("boom", lambda _s: (_ for _ in ()).throw(RuntimeError("card declined")))

    kernel = ScriptedKernel()
    outcome = runtime(kernel).run(failing, {}, run_id="r1")
    assert outcome == Failed("r1", "card declined", "boom")
    assert kernel.params("journal/stepFailed") == [{"runId": "r1", "name": "boom", "error": "card declined"}]
    assert kernel.params("journal/runEnd")[-1]["outcome"] == {
        "status": "failed",
        "error": "card declined",
        "step": "boom",
    }


def test_a_false_post_condition_fails_the_step() -> None:
    @workflow(id="t.post")
    def post(ctx, _data):
        return ctx.step("submit", lambda _s: "Draft", post_condition=lambda text: "Submitted" in text)

    outcome = runtime(ScriptedKernel()).run(post, {}, run_id="r1")
    assert isinstance(outcome, Failed) and outcome.step == "submit"
    assert "postCondition" in outcome.error


def test_input_is_validated_and_must_not_change_on_resume() -> None:
    def validator(value: Any) -> Any:
        if not isinstance(value, dict) or "n" not in value:
            raise ValueError("n is required")
        return value

    @workflow(id="t.validated", input=validator)
    def validated(ctx, data):
        return data["n"]

    with pytest.raises(InputValidationError, match="n is required"):
        runtime(ScriptedKernel()).run(validated, {}, run_id="r1")
    resumed = ScriptedKernel({"$input": {"decision": "replay", "result": {"n": 1}}})
    outcome = runtime(resumed).run(validated, {"n": 2}, run_id="r1")
    assert isinstance(outcome, Failed) and "different input" in outcome.error
    assert InputMismatchError.__name__  # exported


def test_step_results_must_be_json_and_reserved_names_are_refused() -> None:
    @workflow(id="t.json")
    def not_json(ctx, _data):
        return ctx.step("s", lambda _s: object())

    outcome = runtime(ScriptedKernel()).run(not_json, {}, run_id="r1")
    assert isinstance(outcome, Failed) and "plain JSON" in outcome.error

    @workflow(id="t.reserved")
    def reserved(ctx, _data):
        return ctx.step("$mine", lambda _s: 1)

    outcome = runtime(ScriptedKernel()).run(reserved, {}, run_id="r2")
    assert isinstance(outcome, Failed) and "reserved" in outcome.error


def test_actions_carry_their_run_step_and_code_location_and_pages_close_when_the_run_ends() -> None:
    @workflow(id="t.web")
    def web(ctx, _data):
        page = ctx.web.open("https://portal.test")

        def submit(_s):
            page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
            page.locator("role=form").locator("role=button[name='Submit']").click()
            return page.locator("id=status").text_content()

        return ctx.step("submit", submit, retry="never")

    kernel = ScriptedKernel()
    assert runtime(kernel).run(web, {}, run_id="r1") == Completed("r1", "Recorded #1", False)
    fill, click = kernel.params("locator/perform")
    assert fill["action"] == {"kind": "fill", "value": {"$secret": "PORTAL_API_SECRET"}, "clear": True}
    assert fill["runId"] == "r1" and fill["step"] == "submit"
    assert re.search(r"test_runtime\.py:\d+:\d+$", fill["location"]), fill["location"]
    assert click["selector"] == "role=form >> role=button[name='Submit']"
    # The page is closed when the run ends, before the run is reported complete.
    assert kernel.methods().index("target/close") < kernel.methods().index("journal/runEnd")
    assert kernel.params("target/close") == [{"targetId": "t1"}]


def test_secret_refs_are_references_only() -> None:
    assert secrets.ref("TOKEN") == {"$secret": "TOKEN"}
    with pytest.raises(ValueError):
        secrets.ref("")


def test_the_runtime_closes_its_kernel() -> None:
    kernel = ScriptedKernel()
    with Runtime(transport=kernel):
        pass
    assert kernel.closed


def test_a_lockfile_is_configured_for_the_run_and_actions_say_whether_the_step_can_heal() -> None:
    from taskwright import Lockfile

    @workflow(id="t.heal")
    def healing(ctx, _data):
        page = ctx.web.open("https://portal.test")
        ctx.step("plain", lambda _s: page.locator("id=a").click() or 1, read_only=True)
        return ctx.step("checked", lambda _s: page.locator("id=b").click() or 2, post_condition=lambda r: r == 2)

    kernel = ScriptedKernel()
    assert runtime(kernel).run(healing, {}, run_id="h1", lockfile=True) == Completed("h1", 2, False)
    configured = kernel.params("run/configure")[0]
    assert configured["flowId"] == "t.heal" and configured["lockfile"]["update"] is False
    assert configured["lockfile"]["flowPath"].endswith("test_runtime.py")  # next to the flow's own file
    plain, checked = kernel.params("locator/perform")
    assert plain["hasPostCondition"] is False and checked["hasPostCondition"] is True

    other = ScriptedKernel()
    runtime(other).run(healing, {}, run_id="h2", lockfile=Lockfile(flow_path="/tmp/x/invoice.py", update=True))
    assert other.params("run/configure")[0]["lockfile"] == {"flowPath": "/tmp/x/invoice.py", "update": True}
    none = ScriptedKernel()
    runtime(none).run(healing, {}, run_id="h3")
    assert "run/configure" not in none.methods()  # without a lockfile, nothing is configured
