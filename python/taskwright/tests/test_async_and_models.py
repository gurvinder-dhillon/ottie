# SPDX-License-Identifier: Apache-2.0
"""PH1-T01 slice 2: the asyncio API on the same run loop, Pydantic inputs, and the generated protocol models."""

from __future__ import annotations

import asyncio
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, Field
from taskwright import (
    ActionRequest,
    AsyncRuntime,
    Completed,
    Failed,
    InputValidationError,
    Paused,
    Runtime,
    secrets,
    workflow,
)
from taskwright._protocol import JournalStepDecision, PauseDecision, ReplayDecision

from .test_runtime import ScriptedKernel


class AsyncScriptedKernel(ScriptedKernel):
    """The scripted kernel, answering through awaitables like the asyncio transport."""

    is_async = True

    async def request(self, method: str, params: dict[str, Any]) -> Any:  # type: ignore[override]
        await asyncio.sleep(0)  # a real suspension: the sync driver could not run this
        return super().request(method, params)

    async def close(self) -> None:  # type: ignore[override]
        self.closed = True


def run_async(coro: Any) -> Any:
    return asyncio.run(coro)


# ---------------------------------------------------------------- async API


@workflow(id="t.async", version="2.0.0")
async def async_flow(ctx, data):
    page = await ctx.web.open("https://portal.test")

    async def submit(step):
        await page.locator("id=api-secret").fill(secrets.ref("TOKEN"))
        await page.locator("role=button[name='Submit']").click()
        return {"attempt": step.attempt, "status": await page.locator("id=status").text_content()}

    async def confirmed(result):
        await asyncio.sleep(0)
        return result["status"] == "Recorded #1"

    return await ctx.step("submit", submit, retry="never", post_condition=confirmed)


def test_an_async_flow_runs_on_the_same_run_loop() -> None:
    kernel = AsyncScriptedKernel()

    async def main() -> Any:
        async with AsyncRuntime(project="acme", transport=kernel) as runtime:
            return await runtime.run(async_flow, {}, run_id="a1")

    assert run_async(main()) == Completed("a1", {"attempt": 1, "status": "Recorded #1"}, False)
    assert [s["name"] for s in kernel.params("journal/stepBegin")] == ["$input", "submit"]
    fill = kernel.params("locator/perform")[0]
    assert fill["action"]["value"] == {"$secret": "TOKEN"} and fill["step"] == "submit"
    assert kernel.methods().index("target/close") < kernel.methods().index("journal/runEnd")
    assert kernel.closed


def test_async_pause_probe_and_failure_behave_like_the_sync_api() -> None:
    @workflow(id="t.async-probe")
    async def probing(ctx, _data):
        async def check() -> Any:
            return "already there"

        return await ctx.step("submit", lambda _s: "new", check=check)

    @workflow(id="t.async-fail")
    async def failing(ctx, _data):
        async def boom(_s):
            raise RuntimeError("declined")

        return await ctx.step("pay", boom)

    async def main() -> list[Any]:
        out = []
        for flow, decisions in [
            (async_flow, {"submit": {"decision": "pause", "reason": "interrupted"}}),
            (probing, {"submit": {"decision": "probe"}}),
            (failing, {}),
        ]:
            async with AsyncRuntime(transport=AsyncScriptedKernel(decisions)) as runtime:
                out.append(await runtime.run(flow, {}, run_id="r"))
        return out

    paused, probed, failed = run_async(main())
    assert paused == Paused("r", "submit", "interrupted", False)
    assert probed == Completed("r", "already there", False)
    assert failed == Failed("r", "declined", "pay")


def test_async_code_in_the_sync_runtime_fails_clearly_and_an_unstarted_async_runtime_says_so() -> None:
    @workflow(id="t.mixed")
    def mixed(ctx, _data):
        async def body(_s):
            await asyncio.sleep(0.01)
            return 1

        return ctx.step("s", body)

    outcome = Runtime(transport=ScriptedKernel()).run(mixed, {}, run_id="m")
    assert isinstance(outcome, Failed) and outcome.step == "s"
    assert outcome.error == 'the body of step "s" is async: use AsyncRuntime (and await ctx.step, actions and pages)'

    @workflow(id="t.async-flow-in-sync")
    async def async_in_sync(ctx, _data):
        return 1

    outcome = Runtime(transport=ScriptedKernel()).run(async_in_sync, {}, run_id="m2")
    assert isinstance(outcome, Failed) and 'workflow "t.async-flow-in-sync" is async' in outcome.error
    with pytest.raises(RuntimeError, match="not started"):
        run_async(AsyncRuntime(transport=AsyncScriptedKernel()).run(async_flow, {}, run_id="x"))


# ---------------------------------------------------------------- Pydantic inputs


class Invoice(BaseModel):
    number: str = Field(min_length=1)
    amount: float = Field(gt=0)


@workflow(id="t.pydantic", input=Invoice)
def invoice_flow(ctx, invoice):
    return ctx.step("total", lambda _s: f"{invoice['number']}: {invoice['amount']:.2f}")


def test_a_pydantic_input_is_validated_normalised_and_journaled_as_json() -> None:
    kernel = ScriptedKernel()
    outcome = Runtime(transport=kernel).run(invoice_flow, {"number": "INV-1", "amount": "12.5"}, run_id="p1")
    assert outcome == Completed("p1", "INV-1: 12.50", False)
    journaled = kernel.params("journal/stepComplete")[0]
    assert journaled == {"runId": "p1", "name": "$input", "result": {"number": "INV-1", "amount": 12.5}}
    with pytest.raises(InputValidationError, match="amount"):
        Runtime(transport=ScriptedKernel()).run(invoice_flow, {"number": "INV-1", "amount": -1}, run_id="p2")


# ---------------------------------------------------------------- generated models


def test_the_generated_models_parse_kernel_replies_without_changing_json_values() -> None:
    replay = JournalStepDecision.model_validate({"decision": "replay", "result": {"n": [1, 2], "x": 1.5}}).root
    assert isinstance(replay, ReplayDecision) and replay.result == {"n": [1, 2], "x": 1.5}
    assert type(replay.result["n"][0]) is int  # never coerced to float: the journal replays exact values
    assert isinstance(JournalStepDecision.model_validate({"decision": "pause", "reason": "r"}).root, PauseDecision)
    fill = ActionRequest.model_validate({"kind": "fill", "value": {"$secret": "TOKEN"}, "clear": True}).root
    assert type(fill).__name__ == "FillAction"


def test_the_generated_models_are_up_to_date_with_the_protocol_schemas() -> None:
    script = Path(__file__).resolve().parents[1] / "scripts" / "generate_protocol.py"
    result = subprocess.run([sys.executable, str(script), "--check"], capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
