# SPDX-License-Identifier: Apache-2.0
"""AI steps (CAP-28, PH1-T17): ``ctx.ai.extract`` and ``ctx.ai.classify``.

Each is a journaled, read-only step making one model call. The call happens in the kernel (``ai/generate``), which
holds the project's model provider, masks the input, enforces the run's ``modelCallBudget`` and records the
``model.called`` event, exactly as for the TypeScript SDK. The answer is validated here, with Pydantic. A resumed run
returns the journaled answer and never pays for the call again.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Generic, Literal, TypeVar

from pydantic import BaseModel, Field, ValidationError, create_model

from ._errors import AiOutputError, LowConfidenceError

T = TypeVar("T")
L = TypeVar("L", bound=str)


@dataclass(frozen=True)
class Extracted(Generic[T]):
    """What ``ctx.ai.extract`` returns: the data, validated by the schema, and the model's confidence (0 to 1).

    The confidence is the model's own estimate, not a calibrated probability: use ``min_confidence`` as a threshold,
    with a post-condition or a person for what matters."""

    data: T
    confidence: float


@dataclass(frozen=True)
class Classified(Generic[L]):
    """What ``ctx.ai.classify`` returns: one of the labels, and the model's confidence (0 to 1)."""

    label: L
    confidence: float


def _confidence() -> Any:
    return (float, Field(ge=0, le=1))


def _answer_model(kind: str, schema: Any = None, labels: tuple[str, ...] = ()) -> type[BaseModel]:
    if kind == "extract":
        return create_model("Extraction", data=(schema, ...), confidence=_confidence())
    return create_model("Classification", label=(Literal[labels], ...), confidence=_confidence())  # type: ignore[valid-type]


def _issues(error: ValidationError) -> list[str]:
    return [f"{'.'.join(str(p) for p in e['loc']) or '(root)'}: {e['msg']}" for e in error.errors()]


class _Ai:
    """``ctx.ai``. With ``AsyncRuntime``, ``extract`` and ``classify`` return awaitables."""

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def extract(
        self,
        name: str,
        *,
        input: Any,  # noqa: A002 - the step's input, as in the TypeScript SDK
        schema: Any,
        instructions: str | None = None,
        model: str | None = None,
        min_confidence: float | None = None,
        max_output_tokens: int | None = None,
    ) -> Any:
        """Extracts data matching ``schema`` (a Pydantic model, or any type Pydantic validates) from ``input``, in a
        journaled step named ``name``. Returns ``Extracted(data, confidence)``."""
        answer = _answer_model("extract", schema)

        def done(value: dict[str, Any]) -> Extracted[Any]:
            parsed = answer.model_validate(value)
            return Extracted(data=parsed.data, confidence=parsed.confidence)  # type: ignore[attr-defined]

        return self._run(name, "extract", answer, done, input, instructions, model, min_confidence, max_output_tokens)

    def classify(
        self,
        name: str,
        *,
        input: Any,  # noqa: A002
        labels: list[str] | tuple[str, ...],
        instructions: str | None = None,
        model: str | None = None,
        min_confidence: float | None = None,
        max_output_tokens: int | None = None,
    ) -> Any:
        """Picks one of ``labels`` for ``input``, in a journaled step named ``name``. Returns
        ``Classified(label, confidence)``."""
        if not labels:
            raise ValueError(f'classify step "{name}" needs at least one label')
        answer = _answer_model("classify", labels=tuple(labels))

        def done(value: dict[str, Any]) -> Classified[str]:
            return Classified(label=value["label"], confidence=value["confidence"])

        return self._run(name, "classify", answer, done, input, instructions, model, min_confidence, max_output_tokens)

    def _run(
        self,
        name: str,
        kind: str,
        answer: type[BaseModel],
        done: Any,
        input: Any,  # noqa: A002
        instructions: str | None,
        model: str | None,
        min_confidence: float | None,
        max_output_tokens: int | None,
    ) -> Any:
        ctx = self._ctx
        if min_confidence is not None and not 0 <= min_confidence <= 1:
            raise ValueError(f'min_confidence must be a number from 0 to 1 (step "{name}" has {min_confidence})')
        if isinstance(input, BaseModel):
            input = input.model_dump(mode="json")  # noqa: A001
        params: dict[str, Any] = {
            "runId": ctx.run_id,
            "step": name,
            "kind": kind,
            "input": input,
            "schema": answer.model_json_schema(),
        }
        if instructions is not None:
            params["instructions"] = instructions
        if model is not None:
            params["model"] = model
        if max_output_tokens is not None:
            params["maxOutputTokens"] = max_output_tokens

        async def call() -> dict[str, Any]:
            reply = await ctx._request("ai/generate", params)
            try:
                parsed = answer.model_validate(reply["object"])
            except ValidationError as error:
                raise AiOutputError(name, _issues(error)) from None
            confidence = parsed.confidence  # type: ignore[attr-defined]
            if min_confidence is not None and confidence < min_confidence:
                raise LowConfidenceError(name, confidence, min_confidence)
            return parsed.model_dump(mode="json")

        async def step() -> Any:
            # The body returns a plain value in the sync API and a coroutine in the async one, like any step body.
            value = await ctx._step(name, lambda _s: ctx._result(call()), read_only=True)
            return done(value)

        return ctx._result(step())
