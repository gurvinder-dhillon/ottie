# SPDX-License-Identifier: Apache-2.0
"""Flows, steps and runs. The flow's own code (step bodies, checks, post-conditions) runs here, in Python; the kernel
journals every step (ADR-004), so a run survives a crash and never repeats a completed step.

Same semantics as the TypeScript runtime (`@ottie-ai/sdk`): the input is journaled as step ``$input`` and must not
change on resume; a completed step replays its journaled result; an interrupted state-changing step is probed with
its ``check``, re-run under an ``idempotency_key``, or pauses the run instead of repeating; a false ``post_condition``
fails the step; pages and apps a run opened are closed when it ends.

The run loop is written once, as coroutines. ``Runtime`` (sync) drives them without an event loop: its transport
returns plain values, so no await ever suspends. ``AsyncRuntime`` awaits them on the asyncio transport.
"""

from __future__ import annotations

import inspect
import json
import os
import re
import socket
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

from ._ai import _Ai
from ._errors import InputMismatchError, InputValidationError, PostConditionError
from ._kernel import AsyncKernelProcess, KernelProcess, Transport
from ._protocol import (
    JournalEventsResult,
    JournalRunBeginResult,
    JournalStepDecision,
    PauseDecision,
    ProbeDecision,
    ReplayDecision,
    RunEvent,
    RunIdentity,
)
from ._steps import _enter_run
from ._targets import DesktopApp, SecretRef, WebPage, _RunScope

T = TypeVar("T")
INPUT_STEP = "$input"


# ---------------------------------------------------------------- driving coroutines


async def _maybe(value: Any) -> Any:
    """Awaits ``value`` if it is awaitable (async transport or async user code), else returns it."""
    if inspect.isawaitable(value):
        return await value
    return value


def _sync_only(value: Any, what: str) -> Any:
    """In the sync API, refuses async user code with a clear message (instead of an event-loop error later)."""
    if inspect.isawaitable(value):
        if inspect.iscoroutine(value):
            value.close()
        raise TypeError(f"{what} is async: use AsyncRuntime (and await ctx.step, actions and pages)")
    return value


def _drive(coro: Coroutine[Any, Any, T]) -> T:
    """Runs a coroutine that never suspends (the sync API), with no event loop."""
    try:
        coro.send(None)
    except StopIteration as stop:
        return stop.value  # type: ignore[no-any-return]
    coro.close()
    raise RuntimeError("this flow awaited something asynchronous: use AsyncRuntime and async step bodies")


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


def _validate(schema: Any, value: Any, flow_id: str, none_is_null: bool = False) -> Any:
    """Validates and normalises a flow's input: a Pydantic model class, a callable, or None (any JSON). Without a
    schema, no input is ``{}`` in the keyword form and ``None`` in the function form (``none_is_null``)."""
    if schema is None:
        if value is None and none_is_null:
            return None
        return _json(value if value is not None else {}, f'the input of workflow "{flow_id}"')
    validate = getattr(schema, "model_validate", None)
    try:
        if callable(validate):  # a Pydantic v2 model
            return _json(validate(value).model_dump(mode="json"), f'the input of workflow "{flow_id}"')
        return _json(schema(value), f'the input of workflow "{flow_id}"')
    except (TypeError, ValueError) as error:  # pydantic.ValidationError is a ValueError
        raise InputValidationError(f'input for workflow "{flow_id}" is invalid: {error}') from error


@dataclass(frozen=True)
class Workflow(Generic[T]):
    """A flow, made by ``@workflow``. Run it with ``Runtime.run`` (or ``AsyncRuntime.run`` for an async flow).

    ``takes_ctx`` is True for the keyword form (``def flow(ctx, data)``) and False for the function form
    (``def flow(data)``)."""

    id: str
    fn: Callable[..., Any]
    version: str = "0.0.0"
    input: Any = None
    description: str | None = None
    takes_ctx: bool = True


_WORKFLOW_ID = re.compile(r"^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$")


def workflow(
    flow_id: str | None = None,
    /,
    *,
    id: str | None = None,
    version: str = "0.0.0",
    input: Any = None,
    description: str | None = None,
) -> Callable[[Callable[..., Any]], Workflow[Any]]:
    """Declares a flow. Give the id first, and the function takes only the input; ``@step`` functions,
    ``web.open``, ``desktop.launch`` and ``secret()`` inside it find the run on their own::

        @workflow("finance.submit-invoice", version="1.0.0", input=Invoice)
        def submit_invoice(invoice):
            page = web.open(invoice["portal"])
            return submit(page, invoice)

    The keyword form, ``@workflow(id=...)``, still works: its function receives the run's context first
    (``def submit_invoice(ctx, invoice)``), and the two styles mix in one flow.

    ``input`` may be a Pydantic model class (the input is validated and journaled as JSON). Without one, any JSON input
    is accepted; the function form receives ``None`` when the run has no input, the keyword form ``{}``. For
    ``AsyncRuntime``, write ``async def`` flows and steps, and await steps and actions.
    """
    if flow_id is not None and id is not None:
        raise TypeError('give the workflow id once: @workflow("my.flow") or @workflow(id="my.flow")')
    chosen = flow_id if flow_id is not None else id
    if chosen is None:
        raise TypeError('a workflow needs an id: @workflow("my.flow")')
    if not isinstance(chosen, str) or not _WORKFLOW_ID.match(chosen):
        raise ValueError(f'workflow id "{chosen}" must be lowercase words separated by dots or dashes')
    takes_ctx = flow_id is None

    def decorate(fn: Callable[..., Any]) -> Workflow[Any]:
        if not callable(fn):
            raise TypeError(f'workflow "{chosen}" needs a function')
        return Workflow(id=chosen, fn=fn, version=version, input=input, description=description, takes_ctx=takes_ctx)

    return decorate


def secret(name: str) -> SecretRef:
    """A reference to the secret ``name``, to pass to ``fill`` or ``type``. The driver resolves it as it types; this
    process never sees the value. The same in a run and in library mode (``secrets.ref`` is the same function)."""
    if not name:
        raise ValueError("a secret name must not be empty")
    return {"$secret": name}


class _Secrets:
    @staticmethod
    def ref(name: str) -> SecretRef:
        """A reference to the secret ``name``. The driver resolves it as it types; this process never sees it."""
        return secret(name)


secrets = _Secrets()


@dataclass(frozen=True)
class Lockfile:
    """The flow's selector lockfile, for healing broken selectors without a model (ADR-005).

    ``flow_path`` defaults to the flow function's file: ``invoice.py`` -> ``invoice.lock.json`` next to it. A run only
    reads it; ``update=True`` (local development only) records fingerprints and writes accepted heals."""

    flow_path: str | None = None
    environment: str | None = None
    update: bool = False


@dataclass(frozen=True)
class StepContext:
    attempt: int
    idempotency_key: str | None = None


class FlowContext:
    """What a flow function receives. With ``AsyncRuntime``, ``step``, ``web.open`` and ``desktop.launch`` return
    awaitables, and step bodies, checks and post-conditions may be ``async``."""

    def __init__(self, kernel: Transport, run_id: str, is_async: bool) -> None:
        self._kernel = kernel
        self.run_id = run_id
        self._async = is_async
        self._seq = 0
        self._current: str | None = None
        self._current_has_post = False
        self._failed_step: str | None = None
        self._targets: list[WebPage | DesktopApp] = []
        self._scope = _RunScope(run_id, lambda: self._current, lambda: self._current_has_post)
        self.web = _Web(self)
        self.desktop = _Desktop(self)
        self.secrets = secrets
        self.ai = _Ai(self)

    def _result(self, coro: Coroutine[Any, Any, Any]) -> Any:
        return coro if self._async else _drive(coro)

    async def _user(self, value: Any, what: str) -> Any:
        """The result of user code: awaited in the async API, refused if async in the sync API."""
        return await _maybe(value) if self._async else _sync_only(value, what)

    def step(
        self,
        name: str,
        body: Callable[[StepContext], Any],
        *,
        read_only: bool = False,
        idempotency_key: str | None = None,
        retry: str | None = None,
        check: Callable[[], Any] | None = None,
        post_condition: Callable[[Any], Any] | None = None,
    ) -> Any:
        """A durable step: its result is journaled, and on resume it returns the journaled result without running.

        State-changing steps should declare ``check``, ``idempotency_key`` or ``retry="never"`` (ADR-004): without
        them an interrupted step pauses the run instead of repeating."""
        if name.startswith("$"):
            raise ValueError(f'step names starting with "$" are reserved ("{name}")')
        return self._result(self._step(name, body, read_only, idempotency_key, retry, check, post_condition))

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        return await _maybe(self._kernel.request(method, params))

    async def _step(
        self,
        name: str,
        body: Callable[[StepContext], Any],
        read_only: bool = False,
        idempotency_key: str | None = None,
        retry: str | None = None,
        check: Callable[[], Any] | None = None,
        post_condition: Callable[[Any], Any] | None = None,
    ) -> Any:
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
        begin = {"runId": self.run_id, "seq": seq, "name": name, "policy": policy}
        decision = JournalStepDecision.model_validate(await self._request("journal/stepBegin", begin)).root
        if isinstance(decision, ProbeDecision) and check is not None:
            probed = await self._user(check(), f'the check of step "{name}"')
            done = probed is not None
            params: dict[str, Any] = {"runId": self.run_id, "name": name, "done": done}
            if done:
                params["result"] = _json(probed, "a check result")
            decision = JournalStepDecision.model_validate(await self._request("journal/stepProbed", params)).root
        if isinstance(decision, ReplayDecision):
            return decision.result
        if isinstance(decision, PauseDecision):
            raise _PauseRun(name, decision.reason)
        attempt = int(getattr(decision, "attempt", 1))
        self._current = name
        self._current_has_post = post_condition is not None
        try:
            value = await self._user(body(StepContext(attempt, idempotency_key)), f'the body of step "{name}"')
            result = _json(value, f'the result of step "{name}"')
            if post_condition is not None and not await self._user(
                post_condition(result), f'the postCondition of step "{name}"'
            ):
                raise PostConditionError(name)
        except BaseException as error:
            if not isinstance(error, _PauseRun):
                self._failed_step = name
                failed = {"runId": self.run_id, "name": name, "error": str(error)}
                await self._request("journal/stepFailed", failed)
            raise
        finally:
            self._current = None
            self._current_has_post = False
        await self._request("journal/stepComplete", {"runId": self.run_id, "name": name, "result": result})
        return result

    async def _close_targets(self) -> None:
        for target in reversed(self._targets):
            try:
                await _maybe(target.close())
            except Exception:  # noqa: BLE001 - closing is best effort; the kernel closes the rest on exit
                pass
        self._targets.clear()


class _Web:
    def __init__(self, ctx: FlowContext) -> None:
        self._ctx = ctx

    def open(self, url: str) -> Any:
        """Opens a page in the web driver (Playwright by default). It is closed when the run ends."""
        ctx = self._ctx

        async def open_page() -> WebPage:
            reply = await ctx._request("target/openWeb", {"url": url, **ctx._scope.context()})
            page = WebPage(ctx._kernel, reply["targetId"], reply["kind"], ctx._scope)
            ctx._targets.append(page)
            return page

        return ctx._result(open_page())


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
        driver_id: str | None = None,
        driver_options: dict[str, Any] | None = None,
    ) -> Any:
        """Launches an app in the desktop driver, never attaching to one already open. It is closed when the run
        ends (AGENTS.md §7). ``driver_id`` picks another desktop driver (for example ``"provider-java"``), and
        ``driver_options`` are options only that driver understands (for ``provider-java``: ``javaHome``,
        ``jvmArgs``, ``mainClass``, ``classPath``)."""
        ctx = self._ctx
        params: dict[str, Any] = {"app": app, **ctx._scope.context()}
        if args is not None:
            params["args"] = args
        if env is not None:
            params["env"] = env
        if cwd is not None:
            params["cwd"] = cwd
        if timeout_ms is not None:
            params["timeoutMs"] = timeout_ms
        if driver_id is not None:
            params["driverId"] = driver_id
        if driver_options is not None:
            params["driverOptions"] = driver_options

        async def launch_app() -> DesktopApp:
            reply = await ctx._request("target/launchDesktop", params)
            app_handle = DesktopApp(ctx._kernel, reply["targetId"], reply["kind"], ctx._scope)
            ctx._targets.append(app_handle)
            return app_handle

        return ctx._result(launch_app())


# ---------------------------------------------------------------- the run loop


class _RunCore:
    """The run loop shared by ``Runtime`` and ``AsyncRuntime``."""

    def __init__(self, kernel: Any, project: str, environment: str, is_async: bool) -> None:
        self.kernel = kernel
        self.project = project
        self.environment = environment
        self.is_async = is_async
        host = socket.gethostname()
        self.worker = {"id": f"{host}:{os.getpid()}", "host": host}

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        return await _maybe(self.kernel.request(method, params))

    async def events(self, run_id: str) -> list[RunEvent]:
        reply = await self._request("journal/events", {"runId": run_id})
        return [RunEvent.model_validate(e.model_dump()) for e in JournalEventsResult.model_validate(reply).events]

    async def run(
        self,
        flow: Workflow[Any],
        input: Any,
        run_id: str,
        trigger: str,
        trigger_id: str | None,
        lockfile: Lockfile | bool | None = None,
    ) -> RunOutcome:
        data = _validate(flow.input, input, flow.id, none_is_null=not flow.takes_ctx)
        identity = RunIdentity.model_validate(
            {
                "project": self.project,
                "environment": self.environment,
                "flow": {"id": flow.id, "version": flow.version},
                "trigger": {"kind": trigger, **({"id": trigger_id} if trigger_id else {})},
                "worker": self.worker,
            }
        ).model_dump(mode="json", exclude_none=True)
        begun = JournalRunBeginResult.model_validate(
            await self._request("journal/runBegin", {"runId": run_id, "identity": identity})
        )
        if begun.status.value == "completed":
            return Completed(run_id, begun.result, True)
        if begun.status.value == "paused":
            return Paused(run_id, begun.pausedStep or "", begun.reason or "", True)
        resumed = begun.resumed
        if lockfile:
            options = lockfile if isinstance(lockfile, Lockfile) else Lockfile()
            flow_path = options.flow_path or inspect.getsourcefile(flow.fn) or ""
            configured: dict[str, Any] = {"flowPath": os.path.abspath(flow_path), "update": options.update}
            if options.environment:
                configured["environment"] = options.environment
            await self._request("run/configure", {"runId": run_id, "flowId": flow.id, "lockfile": configured})
        ctx = FlowContext(self.kernel, run_id, self.is_async)
        try:
            recorded = await ctx._step(INPUT_STEP, lambda _s: data, read_only=True)
            if _canonical(recorded) != _canonical(data):
                raise InputMismatchError(
                    f'run "{run_id}" was started with a different input; it cannot change when it resumes'
                )
            with _enter_run(ctx):
                called = flow.fn(ctx, data) if flow.takes_ctx else flow.fn(data)
                value = await ctx._user(called, f'workflow "{flow.id}"')
            result = _json(value, f'the result of run "{run_id}"')
        except _PauseRun as pause:
            await ctx._close_targets()
            return Paused(run_id, pause.step, pause.reason, resumed)
        except Exception as error:  # noqa: BLE001 - every failure becomes a failed run, journaled
            await ctx._close_targets()
            message = str(error) or type(error).__name__
            failed_step = ctx._failed_step
            outcome: dict[str, Any] = {"status": "failed", "error": message}
            if failed_step:
                outcome["step"] = failed_step
            await self._request("journal/runEnd", {"runId": run_id, "outcome": outcome})
            return Failed(run_id, message, failed_step)
        await ctx._close_targets()
        await self._request("journal/runEnd", {"runId": run_id, "outcome": {"status": "completed", "result": result}})
        return Completed(run_id, result, resumed)


class Runtime:
    """Runs flows on an Ottie kernel. Use it as a context manager, so the kernel stops with it::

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
        self._kernel: Transport = transport if transport is not None else KernelProcess(cwd=cwd, db=db)
        self._core = _RunCore(self._kernel, project, environment, is_async=False)

    @property
    def project(self) -> str:
        return self._core.project

    @property
    def environment(self) -> str:
        return self._core.environment

    def __enter__(self) -> Runtime:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._kernel.close()

    def events(self, run_id: str) -> list[RunEvent]:
        """The run's events (runs, steps and actions with code locations), as protocol models."""
        return _drive(self._core.events(run_id))

    def run(
        self,
        flow: Workflow[Any],
        input: Any = None,
        *,
        run_id: str,
        trigger: str = "sdk",
        trigger_id: str | None = None,
        lockfile: Lockfile | bool | None = None,
    ) -> RunOutcome:
        """Starts or resumes a run. Returns Completed, Paused or Failed; raises InputValidationError for bad input.

        ``lockfile=True`` (or a ``Lockfile``) heals broken selectors from the flow's lockfile (ADR-005)."""
        return _drive(self._core.run(flow, input, run_id, trigger, trigger_id, lockfile))


class AsyncRuntime:
    """The asyncio version of ``Runtime``::

    async with AsyncRuntime(project="acme-finance") as runtime:
        outcome = await runtime.run(submit_invoice, {...}, run_id="inv-1")

    Flows are ``async def``; ``await ctx.step(...)``, ``await ctx.web.open(...)`` and ``await locator.click()``.
    """

    def __init__(
        self,
        *,
        project: str = "default",
        environment: str = "dev",
        cwd: str | os.PathLike[str] | None = None,
        db: str | None = None,
        transport: Any = None,
    ) -> None:
        self._cwd = cwd
        self._db = db
        self._kernel: Any = transport
        self._project = project
        self._environment = environment
        self._core: _RunCore | None = None

    async def __aenter__(self) -> AsyncRuntime:
        await self.start()
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.close()

    async def start(self) -> None:
        if self._kernel is None:
            self._kernel = await AsyncKernelProcess.start(cwd=self._cwd, db=self._db)
        self._core = _RunCore(self._kernel, self._project, self._environment, is_async=True)

    async def close(self) -> None:
        if self._kernel is not None:
            await _maybe(self._kernel.close())

    def _started(self) -> _RunCore:
        if self._core is None:
            raise RuntimeError("AsyncRuntime is not started: use `async with AsyncRuntime(...) as runtime`")
        return self._core

    async def events(self, run_id: str) -> list[RunEvent]:
        return await self._started().events(run_id)

    async def run(
        self,
        flow: Workflow[Any],
        input: Any = None,
        *,
        run_id: str,
        trigger: str = "sdk",
        trigger_id: str | None = None,
        lockfile: Lockfile | bool | None = None,
    ) -> RunOutcome:
        return await self._started().run(flow, input, run_id, trigger, trigger_id, lockfile)
