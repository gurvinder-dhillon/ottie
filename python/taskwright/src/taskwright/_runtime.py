# SPDX-License-Identifier: Apache-2.0
"""Flows, steps and runs. The flow's own code (step bodies, checks, post-conditions) runs here, in Python; the kernel
journals every step (ADR-004), so a run survives a crash and never repeats a completed step.

Same semantics as the TypeScript runtime (`@taskwright/sdk`): the input is journaled as step ``$input`` and must not
change on resume; a completed step replays its journaled result; an interrupted state-changing step is probed with
its ``check``, re-run under an ``idempotency_key``, or pauses the run instead of repeating; a false ``post_condition``
fails the step; pages and apps a run opened are closed when it ends.
"""

from __future__ import annotations

import json
import os
import socket
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

from ._errors import InputMismatchError, InputValidationError, PostConditionError
from ._kernel import KernelProcess, Transport
from ._targets import DesktopApp, SecretRef, WebPage, _RunScope

T = TypeVar("T")
INPUT_STEP = "$input"


# ---------------------------------------------------------------- outcomes


@dataclass(frozen=True)
class Completed:
    run_id: str
    result: Any
    resumed: bool
    status: str = "completed"


@dataclass(frozen=True)
class Paused:
    run_id: str
    step: str
    reason: str
    resumed: bool
    status: str = "paused"


@dataclass(frozen=True)
class Failed:
    run_id: str
    error: str
    step: str | None = None
    status: str = "failed"


RunOutcome = Completed | Paused | Failed


class _PauseRun(Exception):
    def __init__(self, step: str, reason: str) -> None:
        super().__init__(reason)
        self.step = step
        self.reason = reason


# ---------------------------------------------------------------- flows


def _json(value: Any, what: str) -> Any:
    """A JSON copy of ``value`` (results are journaled as JSON), or a clear error naming what was not JSON."""
    try:
        return json.loads(json.dumps(value, allow_nan=False))
    except (TypeError, ValueError) as error:
        raise TypeError(f"{what} must be plain JSON (dict, list, str, number, bool, None): {error}") from error


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _validate(schema: Any, value: Any, flow_id: str) -> Any:
    """Validates and normalises a flow's input. ``schema`` may be a Pydantic model class, a callable, or None."""
    if schema is None:
        return _json(value if value is not None else {}, f'the input of workflow "{flow_id}"')
    validate = getattr(schema, "model_validate", None)
    try:
        if callable(validate):  # Pydantic v2 model
            return _json(validate(value).model_dump(mode="json"), f'the input of workflow "{flow_id}"')
        return _json(schema(value), f'the input of workflow "{flow_id}"')
    except (TypeError, ValueError) as error:
        raise InputValidationError(f'input for workflow "{flow_id}" is invalid: {error}') from error


@dataclass(frozen=True)
class Workflow(Generic[T]):
    """A flow, made by ``@workflow``. Run it with ``Runtime.run(flow, input, run_id=...)``."""

    id: str
    fn: Callable[[FlowContext, Any], T]
    version: str = "0.0.0"
    input: Any = None
    description: str | None = None


def workflow(
    *, id: str, version: str = "0.0.0", input: Any = None, description: str | None = None
) -> Callable[[Callable[[FlowContext, Any], T]], Workflow[T]]:
    """Declares a flow::

    @workflow(id="finance.submit-invoice", version="1.0.0", input=InvoiceInput)
    def submit_invoice(ctx, invoice):
        page = ctx.web.open(invoice["portal"])
        ...
    """

    def decorate(fn: Callable[[FlowContext, Any], T]) -> Workflow[T]:
        return Workflow(id=id, fn=fn, version=version, input=input, description=description)

    return decorate


class _Secrets:
    @staticmethod
    def ref(name: str) -> SecretRef:
        """A reference to the secret ``name``. The driver resolves it as it types; this process never sees it."""
        if not name:
            raise ValueError("a secret name must not be empty")
        return {"$secret": name}


secrets = _Secrets()


@dataclass(frozen=True)
class StepContext:
    attempt: int
    idempotency_key: str | None = None


class FlowContext:
    """What a flow function receives."""

    def __init__(self, kernel: Transport, run_id: str) -> None:
        self._kernel = kernel
        self.run_id = run_id
        self._seq = 0
        self._current: str | None = None
        self._failed_step: str | None = None
        self._targets: list[WebPage | DesktopApp] = []
        self._scope = _RunScope(run_id, lambda: self._current)
        self.web = _Web(self)
        self.desktop = _Desktop(self)
        self.secrets = secrets

    def step(
        self,
        name: str,
        body: Callable[[StepContext], T],
        *,
        read_only: bool = False,
        idempotency_key: str | None = None,
        retry: str | None = None,
        check: Callable[[], Any] | None = None,
        post_condition: Callable[[Any], bool] | None = None,
    ) -> T:
        """A durable step: its result is journaled, and on resume it returns the journaled result without running.

        State-changing steps should declare ``check``, ``idempotency_key`` or ``retry="never"`` (ADR-004): without
        them an interrupted step pauses the run instead of repeating."""
        if name.startswith("$"):
            raise ValueError(f'step names starting with "$" are reserved ("{name}")')
        return self._step(name, body, read_only, idempotency_key, retry, check, post_condition)

    def _step(
        self,
        name: str,
        body: Callable[[StepContext], T],
        read_only: bool = False,
        idempotency_key: str | None = None,
        retry: str | None = None,
        check: Callable[[], Any] | None = None,
        post_condition: Callable[[Any], bool] | None = None,
    ) -> T:
        if self._current is not None:
            raise RuntimeError(
                f'step "{name}" started while step "{self._current}" is still running: steps run one at a time'
            )
        policy: dict[str, Any] = {}
        if read_only:
            policy["readOnly"] = True
        if idempotency_key:
            policy["idempotencyKey"] = idempotency_key
        if retry:
            policy["retry"] = retry
        if check is not None:
            policy["check"] = True
        seq = self._seq
        self._seq += 1
        decision = self._kernel.request(
            "journal/stepBegin", {"runId": self.run_id, "seq": seq, "name": name, "policy": policy}
        )
        if decision["decision"] == "probe" and check is not None:
            probed = check()
            done = probed is not None
            decision = self._kernel.request(
                "journal/stepProbed",
                {
                    "runId": self.run_id,
                    "name": name,
                    "done": done,
                    **({"result": _json(probed, "a check result")} if done else {}),
                },
            )
        if decision["decision"] == "replay":
            return decision.get("result")  # type: ignore[no-any-return]
        if decision["decision"] == "pause":
            raise _PauseRun(name, decision.get("reason", "paused"))
        self._current = name
        try:
            result = _json(
                body(StepContext(int(decision.get("attempt", 1)), idempotency_key)), f'the result of step "{name}"'
            )
            if post_condition is not None and not post_condition(result):
                raise PostConditionError(name)
        except BaseException as error:
            if not isinstance(error, _PauseRun):
                self._failed_step = name
                self._kernel.request("journal/stepFailed", {"runId": self.run_id, "name": name, "error": str(error)})
            raise
        finally:
            self._current = None
        self._kernel.request("journal/stepComplete", {"runId": self.run_id, "name": name, "result": result})
        return result  # type: ignore[no-any-return]

    def _close_targets(self) -> None:
        for target in reversed(self._targets):
            try:
                target.close()
            except Exception:  # noqa: BLE001 - closing is best effort; the kernel closes the rest on exit
                pass
        self._targets.clear()


class _Web:
    def __init__(self, ctx: FlowContext) -> None:
        self._ctx = ctx

    def open(self, url: str) -> WebPage:
        """Opens a page in the web driver (Playwright by default). It is closed when the run ends."""
        reply = self._ctx._kernel.request("target/openWeb", {"url": url, **self._ctx._scope.context()})
        page = WebPage(self._ctx._kernel, reply["targetId"], reply["kind"], self._ctx._scope)
        self._ctx._targets.append(page)
        return page


class _Desktop:
    def __init__(self, ctx: FlowContext) -> None:
        self._ctx = ctx

    def launch(
        self,
        app: str,
        *,
        args: list[str] | None = None,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_ms: int | None = None,
    ) -> DesktopApp:
        """Launches an app in the desktop driver, never attaching to one already open. It is closed when the run
        ends (AGENTS.md §7)."""
        params: dict[str, Any] = {"app": app, **self._ctx._scope.context()}
        if args is not None:
            params["args"] = args
        if env is not None:
            params["env"] = env
        if cwd is not None:
            params["cwd"] = cwd
        if timeout_ms is not None:
            params["timeoutMs"] = timeout_ms
        reply = self._ctx._kernel.request("target/launchDesktop", params)
        app_handle = DesktopApp(self._ctx._kernel, reply["targetId"], reply["kind"], self._ctx._scope)
        self._ctx._targets.append(app_handle)
        return app_handle


# ---------------------------------------------------------------- runtime


class Runtime:
    """Runs flows on a Taskwright kernel. Use it as a context manager, so the kernel stops with it::

    with Runtime(project="acme-finance") as runtime:
        outcome = runtime.run(submit_invoice, {"portal": url, "invoice": "INV-1"}, run_id="inv-1")
    """

    def __init__(
        self,
        *,
        project: str = "default",
        environment: str = "dev",
        cwd: str | os.PathLike[str] | None = None,
        db: str | None = None,
        transport: Transport | None = None,
    ) -> None:
        self.project = project
        self.environment = environment
        self._kernel: Transport = transport if transport is not None else KernelProcess(cwd=cwd, db=db)
        host = socket.gethostname()
        self._worker = {"id": f"{host}:{os.getpid()}", "host": host}

    def __enter__(self) -> Runtime:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._kernel.close()

    def events(self, run_id: str) -> list[dict[str, Any]]:
        """The run's events: runs, steps and actions, with code locations."""
        return list(self._kernel.request("journal/events", {"runId": run_id})["events"])

    def run(
        self,
        flow: Workflow[Any],
        input: Any = None,
        *,
        run_id: str,
        trigger: str = "sdk",
        trigger_id: str | None = None,
    ) -> RunOutcome:
        """Starts or resumes a run. Returns Completed, Paused or Failed; raises InputValidationError for bad input."""
        data = _validate(flow.input, input, flow.id)
        identity = {
            "project": self.project,
            "environment": self.environment,
            "flow": {"id": flow.id, "version": flow.version},
            "trigger": {"kind": trigger, **({"id": trigger_id} if trigger_id else {})},
            "worker": self._worker,
        }
        begun = self._kernel.request("journal/runBegin", {"runId": run_id, "identity": identity})
        if begun["status"] == "completed":
            return Completed(run_id, begun.get("result"), True)
        if begun["status"] == "paused":
            return Paused(run_id, begun.get("pausedStep", ""), begun.get("reason", ""), True)
        resumed = bool(begun.get("resumed"))
        ctx = FlowContext(self._kernel, run_id)
        try:
            recorded = ctx._step(INPUT_STEP, lambda _s: data, read_only=True)
            if _canonical(recorded) != _canonical(data):
                raise InputMismatchError(
                    f'run "{run_id}" was started with a different input; it cannot change when it resumes'
                )
            result = _json(flow.fn(ctx, data), f'the result of run "{run_id}"')
        except _PauseRun as pause:
            return Paused(run_id, pause.step, pause.reason, resumed)
        except Exception as error:  # noqa: BLE001 - every failure becomes a failed run, journaled
            message = str(error) or type(error).__name__
            failed_step = ctx._failed_step
            self._kernel.request(
                "journal/runEnd",
                {
                    "runId": run_id,
                    "outcome": {"status": "failed", "error": message, **({"step": failed_step} if failed_step else {})},
                },
            )
            return Failed(run_id, message, failed_step)
        finally:
            ctx._close_targets()
        self._kernel.request("journal/runEnd", {"runId": run_id, "outcome": {"status": "completed", "result": result}})
        return Completed(run_id, result, resumed)
