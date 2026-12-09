# SPDX-License-Identifier: Apache-2.0
"""Function-style steps (ADR-009 §6, #232): ``@step(name, ...)`` turns a function into a durable step, and the current
run is found through a ``contextvars.ContextVar`` instead of a threaded ``ctx``. Every call goes through
``ctx.step``, so ADR-004 step semantics are exactly those of ``ctx.step``::

    @step("submit-invoice", check=lambda page, invoice: find_submission(invoice))
    def submit_invoice(page, invoice):
        page.locator("id=invoice-number").fill(invoice)
        ...

The variable is set by ``Runtime.run`` and ``AsyncRuntime.run`` around every flow, in both styles. ``asyncio``
copies the context into each task, so two runs awaited side by side keep their own run.
"""

from __future__ import annotations

import functools
import inspect
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, TypeVar

from ._errors import NotInWorkflowError

if TYPE_CHECKING:
    from ._runtime import FlowContext, StepContext

F = TypeVar("F", bound=Callable[..., Any])


@dataclass
class _RunState:
    ctx: FlowContext
    #: Journal names already used in this attempt, for a clearer error than the journal's duplicate-name check.
    names: set[str] = field(default_factory=set)


_current_run: ContextVar[_RunState | None] = ContextVar("ottie.current_run", default=None)
_current_step: ContextVar[StepContext | None] = ContextVar("ottie.current_step", default=None)


@contextmanager
def _enter_run(ctx: FlowContext) -> Iterator[None]:
    """Makes ``ctx`` the current run while the flow runs: steps and ``web.open`` inside it find this run."""
    token = _current_run.set(_RunState(ctx))
    try:
        yield
    finally:
        _current_run.reset(token)


def _active_flow_context() -> FlowContext | None:
    """The running workflow's context, or None outside one."""
    run = _current_run.get()
    return run.ctx if run is not None else None


def flow_context() -> FlowContext:
    """The running workflow's context: its ``run_id``, ``ai`` and the rest of today's ``ctx``. Most flows never
    need it. Raises ``NotInWorkflowError`` outside a run."""
    ctx = _active_flow_context()
    if ctx is None:
        raise NotInWorkflowError("flow_context()")
    return ctx


def step_context() -> StepContext:
    """The running step's journal context (its ``attempt`` and ``idempotency_key``), for code inside a step body.
    Raises ``RuntimeError`` outside a step."""
    current = _current_step.get()
    if current is None:
        raise RuntimeError("step_context() was called outside a running step")
    return current


def step(
    name: str,
    *,
    read_only: bool = False,
    retry: str | None = None,
    idempotency_key: str | Callable[..., str] | None = None,
    check: Callable[..., Any] | None = None,
    post_condition: Callable[..., Any] | None = None,
    key: Callable[..., str] | None = None,
) -> Callable[[F], F]:
    """Declares a durable step. Each call of the decorated function is one journaled step (ADR-004): its result is
    recorded, and on resume a completed call returns the recorded result without running::

        @step("post-to-erp", idempotency_key=lambda invoice: f"erp-{invoice}")
        def post_to_erp(invoice):
            ...

    The options are those of ``ctx.step``, and every option that is a function receives the step's arguments:
    ``check(*args)``, ``idempotency_key(*args)``, ``post_condition(result, *args)``. State-changing steps should
    declare ``check``, ``idempotency_key`` or ``retry="never"``; without them an interrupted call pauses the run.

    ``key(*args)`` tells repeated calls of one step in a run apart: the call is journaled as ``<name>:<key>``. A step
    called more than once in a run (in a loop, say) needs one, and it must be the same on every resume.

    The arguments are not journaled: on resume, a completed call returns its recorded result whatever it is passed.
    Under ``AsyncRuntime`` a call returns an awaitable (``await submit(page, invoice)``), and the function may be
    ``async def``. Called outside a running workflow, a step raises ``NotInWorkflowError``.
    """
    if not isinstance(name, str) or not name:
        raise ValueError("a step needs a name")
    if name.startswith("$"):
        raise ValueError(f'step names starting with "$" are reserved ("{name}")')
    if retry is not None and retry != "never":
        raise ValueError(f'step "{name}": retry must be "never" or None')

    def decorate(fn: F) -> F:
        if not callable(fn):
            raise TypeError(f'step "{name}" needs a function')
        is_async = inspect.iscoroutinefunction(fn)

        @functools.wraps(fn)
        def call(*args: Any, **kwargs: Any) -> Any:
            run = _current_run.get()
            if run is None:
                raise NotInWorkflowError(f'step "{name}"')
            journal_name = f"{name}:{key(*args, **kwargs)}" if key is not None else name
            if journal_name in run.names:
                raise RuntimeError(
                    f'step "{journal_name}" was called twice in one run. Give it a key that tells the calls apart, '
                    f'e.g. @step("{name}", key=lambda invoice: invoice["id"])'
                )
            run.names.add(journal_name)

            def body(journal: StepContext) -> Any:
                if is_async:

                    async def run_async() -> Any:
                        token = _current_step.set(journal)
                        try:
                            return await fn(*args, **kwargs)
                        finally:
                            _current_step.reset(token)

                    return run_async()
                token = _current_step.set(journal)
                try:
                    return fn(*args, **kwargs)
                finally:
                    _current_step.reset(token)

            options: dict[str, Any] = {}
            if read_only:
                options["read_only"] = True
            if retry is not None:
                options["retry"] = retry
            if idempotency_key is not None:
                options["idempotency_key"] = (
                    idempotency_key(*args, **kwargs) if callable(idempotency_key) else idempotency_key
                )
            if check is not None:
                options["check"] = lambda: check(*args, **kwargs)
            if post_condition is not None:
                options["post_condition"] = lambda result: post_condition(result, *args, **kwargs)
            return run.ctx.step(journal_name, body, **options)

        call.step_name = name  # type: ignore[attr-defined]
        return call  # type: ignore[return-value]

    return decorate
