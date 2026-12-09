# SPDX-License-Identifier: Apache-2.0
"""Function-style steps and workflows (ADR-009 §6, #232), against a scripted kernel: no Node, no browser.

Ported from the TypeScript prototype's tests (packages/sdk-ts/src/steps.test.ts). ADR-004 semantics come from
``ctx.step``, so these tests check the wiring: the run is found through a ContextVar, every option reaches
``ctx.step`` with the step's arguments, and ``web`` / ``desktop`` / ``secret`` use the run inside one.
"""

from __future__ import annotations

import asyncio
import re
from typing import Any

import pytest
from ottie import (
    AsyncRuntime,
    Completed,
    Failed,
    InputValidationError,
    NotInWorkflowError,
    Paused,
    Runtime,
    desktop,
    flow_context,
    secret,
    secrets,
    step,
    step_context,
    web,
    workflow,
)
from pydantic import BaseModel

from .test_async_and_models import AsyncScriptedKernel
from .test_runtime import ScriptedKernel


class Kernel(ScriptedKernel):
    """The scripted kernel, which also launches desktop apps."""

    def request(self, method: str, params: dict[str, Any]) -> Any:
        if method == "target/launchDesktop":
            self.calls.append((method, params))
            self._targets += 1
            return {"targetId": f"t{self._targets}", "kind": "desktop"}
        return super().request(method, params)


class AsyncKernel(AsyncScriptedKernel, Kernel):
    pass


def runtime(kernel: ScriptedKernel) -> Runtime:
    return Runtime(project="acme", environment="test", transport=kernel)


ran: list[Any] = []


def setup_function() -> None:
    ran.clear()


# The flow from test_runtime.py, in the function style: named steps, no ctx.
@step("submit-invoice", post_condition=lambda result, _page, invoice: result["submitted"] == invoice)
def submit_invoice(page, invoice):
    ran.append(f"submit {invoice}")
    page.locator("role=textbox[name='Invoice']").fill(invoice)
    page.locator("role=textbox[name='PIN']").fill(secret("PORTAL_PIN"))
    page.locator("role=button[name='Submit']").click()
    return {"submitted": invoice}


@step("post-to-erp", idempotency_key=lambda invoice: f"erp-{invoice}")
def post_to_erp(invoice):
    ran.append(f"post {invoice}")
    erp = desktop.launch("AcmeERP")
    erp.locator("role=textbox[name='Invoice']").fill(invoice)
    return f"posted {invoice}"


@workflow("finance.submit-invoice")
def invoice_flow(data):
    page = web.open(data["portal"])
    submit_invoice(page, data["invoice"])
    return {"invoice": data["invoice"], "status": post_to_erp(data["invoice"])}


def test_runs_a_flow_with_no_ctx_where_web_desktop_and_secret_find_the_run_and_a_rerun_replays() -> None:
    kernel = Kernel()
    data = {"invoice": "INV-1", "portal": "https://portal.test/"}
    outcome = runtime(kernel).run(invoice_flow, data, run_id="fn-1")
    assert outcome == Completed("fn-1", {"invoice": "INV-1", "status": "posted INV-1"}, False)
    assert ran == ["submit INV-1", "post INV-1"]

    steps = kernel.params("journal/stepBegin")
    assert [(s["name"], s["policy"]) for s in steps] == [
        ("$input", {"readOnly": True}),
        ("submit-invoice", {}),
        ("post-to-erp", {"idempotencyKey": "erp-INV-1"}),
    ]
    # web.open and desktop.launch went to the run's kernel, scoped to the run.
    assert kernel.params("target/openWeb")[0]["runId"] == "fn-1"
    assert kernel.params("target/launchDesktop")[0]["runId"] == "fn-1"
    actions = kernel.params("locator/perform")
    assert [a["step"] for a in actions] == ["submit-invoice"] * 3 + ["post-to-erp"]
    assert actions[1]["action"]["value"] == {"$secret": "PORTAL_PIN"}  # a reference, never the value
    # Code locations point at the flow's own lines, not at the SDK's step wrapper.
    assert all(re.search(r"test_steps\.py:\d+:\d+$", a["location"]) for a in actions), actions
    # Both targets are closed when the run ends, before the run is reported complete.
    assert [p["targetId"] for p in kernel.params("target/close")] == ["t2", "t1"]
    assert kernel.methods().index("target/close") < kernel.methods().index("journal/runEnd")

    ran.clear()
    replay = Kernel(
        {
            "$input": {"decision": "replay", "result": data},
            "submit-invoice": {"decision": "replay", "result": {"submitted": "INV-1"}},
            "post-to-erp": {"decision": "replay", "result": "posted INV-1"},
        }
    )
    assert runtime(replay).run(invoice_flow, data, run_id="fn-1") == Completed(
        "fn-1", {"invoice": "INV-1", "status": "posted INV-1"}, False
    )
    assert ran == []  # completed steps return their journaled result without running
    assert "journal/stepComplete" not in replay.methods()


def test_a_step_called_outside_a_workflow_raises_an_error_naming_the_step() -> None:
    with pytest.raises(NotInWorkflowError, match=r'^step "post-to-erp" was called outside a running workflow'):
        post_to_erp("INV-1")
    with pytest.raises(NotInWorkflowError, match=r"flow_context\(\) was called outside a running workflow"):
        flow_context()
    with pytest.raises(RuntimeError, match=r"step_context\(\) was called outside a running step"):
        step_context()
    assert ran == []
    assert post_to_erp.step_name == "post-to-erp"
    assert post_to_erp.__name__ == "post_to_erp"  # functools.wraps keeps the function's identity


def test_passes_the_steps_arguments_to_check_idempotency_key_and_post_condition_and_keeps_retry_never() -> None:
    seen: list[Any] = []

    @step("keyed", idempotency_key=lambda n: f"k-{n}")
    def keyed(n):
        seen.append(["key", step_context().idempotency_key])
        return n

    @step("checked", check=lambda n: seen.append(["check", n]) or n * 10)
    def checked(n):
        raise AssertionError("the check found the step done, so the body must not run")

    @step("never", retry="never", check=lambda n: 0)
    def never(n):
        return n

    @step("posted", post_condition=lambda result, n: seen.append(["post", result, n]) or True)
    def posted(n):
        return n + 1

    @step("named", read_only=True)
    def named(n, *, scale):
        return n * scale

    @workflow("t.options")
    def flow(n):
        return [keyed(n), posted(n), checked(n), named(n, scale=3), never(n)]

    kernel = Kernel({"checked": {"decision": "probe"}, "never": {"decision": "pause", "reason": "retry: 'never'"}})
    assert runtime(kernel).run(flow, 7, run_id="o") == Paused("o", "never", "retry: 'never'", False)
    assert seen == [["key", "k-7"], ["post", 8, 7], ["check", 7]]
    policies = {s["name"]: s["policy"] for s in kernel.params("journal/stepBegin")}
    assert policies["keyed"] == {"idempotencyKey": "k-7"}
    assert policies["checked"] == {"check": True}
    assert policies["named"] == {"readOnly": True}
    assert policies["never"] == {"retry": "never", "check": True}
    assert kernel.params("journal/stepProbed")[0] == {"runId": "o", "name": "checked", "done": True, "result": 70}

    @step("bad-post", post_condition=lambda result, n: result == n)
    def bad_post(n):
        return n + 1

    failed = runtime(Kernel()).run(workflow("t.bad-post")(lambda n: bad_post(n)), 1, run_id="p")
    assert isinstance(failed, Failed) and failed.step == "bad-post" and "postCondition" in failed.error


def test_a_step_called_twice_needs_a_key_and_with_one_each_call_is_its_own_journaled_step() -> None:
    @step("pay", idempotency_key=lambda invoice: invoice)
    def once(invoice):
        return f"paid {invoice}"

    @workflow("t.twice")
    def twice(_data):
        return [once("A"), once("B")]

    outcome = runtime(Kernel()).run(twice, None, run_id="twice")
    assert isinstance(outcome, Failed)
    assert re.search(r'step "pay" was called twice in one run\. Give it a key', outcome.error), outcome.error

    @step("pay", idempotency_key=lambda invoice: invoice, key=lambda invoice: invoice)
    def keyed_pay(invoice):
        return f"paid {invoice}"

    @workflow("t.loop")
    def loop(invoices):
        return [keyed_pay(invoice) for invoice in invoices]

    kernel = Kernel()
    assert runtime(kernel).run(loop, ["A", "B"], run_id="loop") == Completed("loop", ["paid A", "paid B"], False)
    assert [s["name"] for s in kernel.params("journal/stepBegin")] == ["$input", "pay:A", "pay:B"]


class Doubled(BaseModel):
    n: int = 4


def test_workflow_with_an_id_first_defaults_version_and_input_and_still_validates_a_schema() -> None:
    @workflow("t.plain")
    def plain(data):
        return {"input": data}

    assert (plain.id, plain.version, plain.description, plain.takes_ctx) == ("t.plain", "0.0.0", None, False)
    kernel = Kernel()
    assert runtime(kernel).run(plain, run_id="plain") == Completed("plain", {"input": None}, False)
    assert kernel.params("journal/stepComplete")[0] == {"runId": "plain", "name": "$input", "result": None}

    @workflow("t.typed", version="2.1.0", description="Doubles n.", input=Doubled)
    def typed(data):
        return data["n"] * 2

    assert (typed.version, typed.description) == ("2.1.0", "Doubles n.")
    assert runtime(Kernel()).run(typed, {}, run_id="typed") == Completed("typed", 8, False)
    with pytest.raises(InputValidationError):
        runtime(Kernel()).run(typed, {"n": "x"}, run_id="bad")

    with pytest.raises(ValueError, match="must be lowercase words"):
        workflow("Not An Id")
    with pytest.raises(ValueError, match="must be lowercase words"):
        workflow(id="Not An Id")
    with pytest.raises(TypeError, match="give the workflow id once"):
        workflow("t.a", id="t.a")
    with pytest.raises(TypeError, match="needs an id"):
        workflow()
    with pytest.raises(ValueError, match="reserved"):
        step("$input")
    with pytest.raises(ValueError, match='retry must be "never"'):
        step("s", retry="always")


def test_the_keyword_form_with_ctx_can_call_function_style_steps_so_flows_can_move_one_step_at_a_time() -> None:
    @workflow(id="t.mixed")
    def mixed(ctx, data):
        page = ctx.web.open("https://portal.test/")
        submit_invoice(page, data["invoice"])
        return ctx.step("after", lambda _s: flow_context().run_id)

    kernel = Kernel()
    assert mixed.takes_ctx
    assert runtime(kernel).run(mixed, {"invoice": "INV-M"}, run_id="mixed") == Completed("mixed", "mixed", False)
    assert ran == ["submit INV-M"]
    assert [s["name"] for s in kernel.params("journal/stepBegin")] == ["$input", "submit-invoice", "after"]


def test_inside_a_workflow_web_open_refuses_library_only_options() -> None:
    @workflow("t.library-options")
    def flow(_data):
        web.open("https://portal.test/", cwd="/tmp")
        return True

    kernel = Kernel()
    outcome = runtime(kernel).run(flow, None, run_id="lib")
    assert isinstance(outcome, Failed)
    assert re.search(r"web\.open inside a workflow uses the runtime's driver and secrets; cwd", outcome.error)
    assert kernel.params("target/openWeb") == []


def test_secret_is_a_reference_in_and_out_of_a_run() -> None:
    assert secret("TOKEN") == secrets.ref("TOKEN") == {"$secret": "TOKEN"}
    with pytest.raises(ValueError):
        secret("")


def test_async_steps_run_under_async_runtime_and_interleaved_runs_keep_their_own_context() -> None:
    @step("who")
    async def who_am_i(delay):
        await asyncio.sleep(delay)
        return [flow_context().run_id, step_context().attempt]

    @step("double", read_only=True, check=lambda n: None)
    def double(n):  # a plain def step: under AsyncRuntime the call is awaited all the same
        return n * 2

    @workflow("t.parallel")
    async def flow(data):
        page = await web.open("https://portal.test/")
        await page.locator("id=pin").fill(secret("PIN"))
        return {"who": await who_am_i(data["delay"]), "double": await double(data["n"])}

    kernels = [AsyncKernel(), AsyncKernel()]

    async def one(kernel: AsyncKernel, run_id: str, delay: float) -> Any:
        async with AsyncRuntime(transport=kernel) as rt:
            return await rt.run(flow, {"delay": delay, "n": 2}, run_id=run_id)

    async def main() -> list[Any]:
        # run-a sleeps longer, so run-b's step starts and finishes while run-a's is still running.
        return list(await asyncio.gather(one(kernels[0], "run-a", 0.02), one(kernels[1], "run-b", 0.0)))

    a, b = asyncio.run(main())
    assert a == Completed("run-a", {"who": ["run-a", 1], "double": 4}, False)
    assert b == Completed("run-b", {"who": ["run-b", 1], "double": 4}, False)
    for kernel, run_id in zip(kernels, ["run-a", "run-b"], strict=True):
        assert kernel.params("target/openWeb")[0]["runId"] == run_id
        assert kernel.params("locator/perform")[0]["runId"] == run_id


def test_an_async_step_in_the_sync_runtime_fails_clearly() -> None:
    @step("later")
    async def later():
        return 1

    @workflow("t.async-in-sync")
    def flow(_data):
        return later()

    outcome = runtime(Kernel()).run(flow, None, run_id="s")
    assert isinstance(outcome, Failed) and outcome.step == "later"
    assert "is async: use AsyncRuntime" in outcome.error
