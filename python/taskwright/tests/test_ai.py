# SPDX-License-Identifier: Apache-2.0
"""AI steps from Python (PH1-T17), end to end on the real kernel: a Python flow's ``ctx.ai.extract`` and
``ctx.ai.classify`` reach the kernel, which calls the project's model provider (``@taskwright/llm-ai-sdk``, Ollama
mode) over HTTP. The "Ollama" here is a local server replaying recorded answers: no live model, no key, no cost.

Needs the kernel built (``pnpm build``).
"""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Literal

import pytest
from pydantic import BaseModel
from taskwright import AsyncRuntime, Classified, Completed, Extracted, Failed, Runtime, workflow

from .conftest import REPO


class Invoice(BaseModel):
    number: str
    total: float
    currency: Literal["EUR", "USD"]


class FakeOllama:
    """An OpenAI-compatible chat server that answers from a list and keeps every request."""

    def __init__(self) -> None:
        self.answers: list[Any] = []
        self.requests: list[dict[str, Any]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802 - http.server's naming
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.requests.append({"path": self.path, "body": body})
                answer = outer.answers.pop(0) if outer.answers else {}
                reply = {
                    "id": "chatcmpl-1",
                    "object": "chat.completion",
                    "created": 1_764_800_000,
                    "model": body["model"],
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": json.dumps(answer)},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 120, "completion_tokens": 15, "total_tokens": 135},
                }
                data = json.dumps(reply).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def ollama() -> Iterator[FakeOllama]:
    server = FakeOllama()
    try:
        yield server
    finally:
        server.close()


def configure(project: Path, ollama: FakeOllama | None, settings: dict[str, Any] | None = None) -> Path:
    """Adds the model provider to the project made by `taskwright init`, as `npm install` + config would."""
    config_path = project / "taskwright.config.json"
    config = json.loads(config_path.read_text())
    if ollama is not None:
        modules = project / "node_modules" / "@taskwright"
        modules.mkdir(parents=True, exist_ok=True)
        (modules / "llm-ai-sdk").symlink_to(REPO / "plugins" / "llm-ai-sdk", target_is_directory=True)
        config["plugins"] = [
            *config.get("plugins", []),
            {
                "package": "@taskwright/llm-ai-sdk",
                "options": {"provider": "ollama", "baseURL": ollama.url, "model": "llama3.2"},
            },
        ]
    if settings:
        config["settings"] = {**config.get("settings", {}), **settings}
    config_path.write_text(json.dumps(config))
    return project


@workflow(id="python.read-invoice")
def read_invoice(ctx, data):
    route = ctx.ai.classify("route", input=data["email"], labels=["invoice", "complaint", "other"])
    assert isinstance(route, Classified)
    if route.label != "invoice":
        return {"skipped": route.label}
    invoice = ctx.ai.extract(
        "read-invoice",
        input=data["email"],
        schema=Invoice,
        instructions="total is the amount due, with tax.",
        min_confidence=0.6,
    )
    assert isinstance(invoice, Extracted) and isinstance(invoice.data, Invoice)  # a real Pydantic instance
    return {"number": invoice.data.number, "total": invoice.data.total, "confidence": invoice.confidence}


EMAIL = "Invoice INV-7 for EUR 120.50 is due on 1 January."
ROUTE = {"label": "invoice", "confidence": 0.97}
INVOICE = {"data": {"number": "INV-7", "total": 120.5, "currency": "EUR"}, "confidence": 0.92}


def test_a_python_flow_classifies_and_extracts_through_the_kernel_and_never_pays_twice(
    project: Path, ollama: FakeOllama
) -> None:
    ollama.answers = [ROUTE, INVOICE]
    configure(project, ollama)
    with Runtime(project="ai", cwd=str(project)) as runtime:
        outcome = runtime.run(read_invoice, {"email": EMAIL}, run_id="ai-py-1")
        assert outcome == Completed("ai-py-1", {"number": "INV-7", "total": 120.5, "confidence": 0.92}, False)
        events = runtime.events("ai-py-1")
        # A resumed or replayed run returns the journaled answers: no new request reaches the model.
        again = runtime.run(read_invoice, {"email": EMAIL}, run_id="ai-py-1")
        assert again == Completed("ai-py-1", outcome.result, True)

    assert [r["path"] for r in ollama.requests] == ["/v1/chat/completions", "/v1/chat/completions"]
    route_req, invoice_req = (r["body"] for r in ollama.requests)
    # The kernel adds the same instructions as the TypeScript SDK, then the flow's own.
    system = invoice_req["messages"][0]["content"]
    assert system.startswith("You extract structured data from the input.")
    assert system.endswith("total is the amount due, with tax.")
    assert route_req["messages"][0]["content"].startswith("You classify the input.")
    assert any(EMAIL in m["content"] for m in invoice_req["messages"])
    # The JSON Schema comes from the Pydantic model, through the provider's structured output.
    schema = json.dumps(invoice_req["response_format"])
    assert '"currency"' in schema and '"EUR"' in schema and '"confidence"' in schema

    calls = [e for e in events if e.type == "model.called"]
    assert [(e.step, e.model, e.input_tokens, e.output_tokens) for e in calls] == [
        ("route", "ollama:llama3.2", 120, 15),
        ("read-invoice", "ollama:llama3.2", 120, 15),
    ]
    assert calls[-1].model_calls == 2


def test_an_answer_that_does_not_match_the_pydantic_model_fails_the_step_and_is_still_counted(
    project: Path, ollama: FakeOllama
) -> None:
    ollama.answers = [ROUTE, {"data": {"number": "INV-7", "total": "lots", "currency": "GBP"}, "confidence": 0.9}]
    configure(project, ollama)
    with Runtime(project="ai", cwd=str(project)) as runtime:
        outcome = runtime.run(read_invoice, {"email": EMAIL}, run_id="ai-py-2")
        events = runtime.events("ai-py-2")
    assert isinstance(outcome, Failed) and outcome.step == "read-invoice"
    assert "does not match the schema" in outcome.error and "data.total" in outcome.error
    assert [e.step for e in events if e.type == "model.called"] == ["route", "read-invoice"]


def test_min_confidence_refuses_a_doubtful_answer(project: Path, ollama: FakeOllama) -> None:
    ollama.answers = [ROUTE, {**INVOICE, "confidence": 0.3}]
    configure(project, ollama)
    with Runtime(project="ai", cwd=str(project)) as runtime:
        outcome = runtime.run(read_invoice, {"email": EMAIL}, run_id="ai-py-3")
    assert isinstance(outcome, Failed) and 'confidence for step "read-invoice" is 0.3' in outcome.error


def test_the_projects_model_call_budget_stops_spending(project: Path, ollama: FakeOllama) -> None:
    ollama.answers = [ROUTE, INVOICE]
    configure(project, ollama, {"modelCallBudget": 1})
    with Runtime(project="ai", cwd=str(project)) as runtime:
        outcome = runtime.run(read_invoice, {"email": EMAIL}, run_id="ai-py-4")
    assert isinstance(outcome, Failed) and outcome.step == "read-invoice"
    assert "used its budget of 1 model calls" in outcome.error
    assert len(ollama.requests) == 1


def test_without_a_provider_the_step_says_how_to_configure_one(project: Path) -> None:
    configure(project, None)
    with Runtime(project="ai", cwd=str(project)) as runtime:
        outcome = runtime.run(read_invoice, {"email": EMAIL}, run_id="ai-py-5")
    assert isinstance(outcome, Failed) and outcome.step == "route"
    assert "@taskwright/llm-ai-sdk" in outcome.error


@workflow(id="python.read-invoice-async")
async def read_invoice_async(ctx, data):
    route = await ctx.ai.classify("route", input=data["email"], labels=["invoice", "other"])
    invoice = await ctx.ai.extract("read-invoice", input={"email": data["email"]}, schema=Invoice)
    return {"label": route.label, "currency": invoice.data.currency}


def test_ai_steps_on_asyncio(project: Path, ollama: FakeOllama) -> None:
    ollama.answers = [ROUTE, INVOICE]
    configure(project, ollama)

    async def main() -> Any:
        async with AsyncRuntime(project="ai", cwd=str(project)) as runtime:
            return await runtime.run(read_invoice_async, {"email": EMAIL}, run_id="ai-py-6")

    outcome = asyncio.run(main())
    assert isinstance(outcome, Completed) and outcome.result == {"label": "invoice", "currency": "EUR"}
    # A JSON input is sent as JSON.
    assert '\\"email\\"' in json.dumps(ollama.requests[1]["body"]["messages"])


def test_bad_arguments_are_refused_before_any_call(project: Path, ollama: FakeOllama) -> None:
    configure(project, ollama)

    @workflow(id="python.bad-ai")
    def bad(ctx, _data):
        return ctx.ai.classify("c", input="x", labels=["a"], min_confidence=2).label

    with Runtime(project="ai", cwd=str(project)) as runtime:
        outcome = runtime.run(bad, {}, run_id="ai-py-7")
    assert isinstance(outcome, Failed) and "min_confidence must be a number from 0 to 1" in outcome.error
    assert ollama.requests == []
