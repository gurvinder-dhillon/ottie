# SPDX-License-Identifier: Apache-2.0
"""Pages, apps and locators. The kernel drives them; this side only names them and sends actions.

Locators are lazy: nothing is resolved until an action runs. Actions auto-wait and are strict (one element), like
Playwright, and raise when they fail: a flow must never carry on after a click that did not happen.

One implementation serves both APIs: with the sync transport each method returns its value, with the asyncio
transport it returns an awaitable (``await page.locator(...).click()``).
"""

from __future__ import annotations

import inspect
import os
import re
import sys
from collections.abc import Callable
from typing import Any

from ._kernel import Transport

#: A secret reference: the driver resolves the value as it types; this process never sees it.
SecretRef = dict[str, str]
TextOrSecret = str | SecretRef

_SDK_DIR = os.path.dirname(os.path.abspath(__file__))


def then(value: Any, fn: Callable[[Any], Any]) -> Any:
    """``fn(value)``, or, when ``value`` is awaitable (the asyncio transport), an awaitable of it."""
    if inspect.isawaitable(value):

        async def chain() -> Any:
            return fn(await value)

        return chain()
    return fn(value)


def caller_location() -> str | None:
    """The first frame outside this SDK, as ``file:line:column`` relative to the working directory (PH1-T09)."""
    frame = sys._getframe(1)  # noqa: SLF001 - cheap, and what `inspect.stack()` uses underneath
    while frame is not None:
        filename = os.path.abspath(frame.f_code.co_filename)
        if not filename.startswith(_SDK_DIR + os.sep):
            column = 1
            try:
                positions = list(frame.f_code.co_positions())
                index = frame.f_lasti // 2
                if 0 <= index < len(positions) and positions[index][2] is not None:
                    column = (positions[index][2] or 0) + 1
            except (AttributeError, IndexError):
                pass
            try:
                shown = os.path.relpath(filename)
            except ValueError:  # another drive on Windows
                shown = filename
            return f"{shown}:{frame.f_lineno}:{column}"
        frame = frame.f_back
    return None


class _RunScope:
    """Which run and step actions belong to, so the kernel records them as run events."""

    def __init__(
        self,
        run_id: str | None,
        current_step: Callable[[], str | None],
        has_post_condition: Callable[[], bool] = lambda: False,
    ) -> None:
        self.run_id = run_id
        self.current_step = current_step
        self.has_post_condition = has_post_condition

    def context(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        if self.run_id:
            out["runId"] = self.run_id
        step = self.current_step()
        if step:
            out["step"] = step
            # A heal is only used in a step that declares a post-condition (ADR-005 §7).
            out["hasPostCondition"] = self.has_post_condition()
        location = caller_location()
        if location:
            out["location"] = location
        return out


class Locator:
    """A lazy handle to elements of a page or app."""

    def __init__(
        self, kernel: Transport, target_id: str, selector: str, scope: _RunScope, timeout_ms: int | None
    ) -> None:
        self._kernel = kernel
        self._target_id = target_id
        self.selector = selector
        self._scope = scope
        self._timeout_ms = timeout_ms

    def _base(self, timeout_ms: int | None) -> dict[str, Any]:
        timeout = timeout_ms if timeout_ms is not None else self._timeout_ms
        return {
            "targetId": self._target_id,
            "selector": self.selector,
            **({"timeoutMs": timeout} if timeout is not None else {}),
            **self._scope.context(),
        }

    def _perform(self, action: dict[str, Any], timeout_ms: int | None) -> Any:
        reply = self._kernel.request("locator/perform", {**self._base(timeout_ms), "action": action})
        return then(reply, lambda r: (r or {}).get("value"))

    # Chaining
    def locator(self, selector: str) -> Locator:
        """Elements matching ``selector`` inside this one."""
        return Locator(
            self._kernel, self._target_id, f"{self.selector} >> {selector.strip()}", self._scope, self._timeout_ms
        )

    def nth(self, index: int) -> Locator:
        return self.locator(f"nth={index}")

    def first(self) -> Locator:
        return self.nth(0)

    # Actions
    def click(self, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "click"}, timeout_ms)

    def fill(self, value: TextOrSecret, *, timeout_ms: int | None = None) -> Any:
        """Replaces the element's value. Pass ``secrets.ref(name)`` for secrets: the driver injects the value."""
        return self._perform({"kind": "fill", "value": value, "clear": True}, timeout_ms)

    def type(self, text: TextOrSecret, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "type", "text": text}, timeout_ms)

    def press(self, key: str, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "press", "key": key}, timeout_ms)

    def select(self, value: str, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "select", "value": value}, timeout_ms)

    def check(self, checked: bool = True, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "check", "checked": checked}, timeout_ms)

    def hover(self, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "hover"}, timeout_ms)

    def focus(self, *, timeout_ms: int | None = None) -> Any:
        return self._perform({"kind": "focus"}, timeout_ms)

    def read(self, prop: str = "text", *, timeout_ms: int | None = None) -> Any:
        """The element's text (default), value, name or checked state."""
        return self._perform({"kind": "read", "property": prop}, timeout_ms)

    # Queries
    def text_content(self, *, timeout_ms: int | None = None) -> Any:
        """The element's text as the driver's snapshot shows it (its value, else its name); waits like an action."""
        return then(self._kernel.request("locator/textContent", self._base(timeout_ms)), lambda r: str(r["text"]))

    def wait_for(
        self,
        *,
        state: str | None = None,
        has_text: str | re.Pattern[str] | None = None,
        timeout_ms: int | None = None,
    ) -> Any:
        """Waits until the element is ``visible`` (default), ``hidden``, ``attached`` or ``detached``, optionally
        with text containing ``has_text`` (a string) or matching it (a compiled pattern, JavaScript syntax)."""
        params = self._base(timeout_ms)
        if state:
            params["state"] = state
        if isinstance(has_text, re.Pattern):
            params["hasTextPattern"] = has_text.pattern
        elif has_text is not None:
            params["hasText"] = has_text
        return then(self._kernel.request("locator/waitFor", params), lambda _r: None)

    def count(self) -> Any:
        """How many elements match now (no waiting)."""
        return then(self._kernel.request("locator/count", self._base(None)), lambda r: int(r["count"]))


async def _done() -> None:
    return None


class _Target:
    def __init__(self, kernel: Transport, target_id: str, kind: str, scope: _RunScope) -> None:
        self._kernel = kernel
        self.target_id = target_id
        self.kind = kind
        self._scope = scope
        self._closed = False

    def locator(self, selector: str, *, timeout_ms: int | None = None) -> Locator:
        return Locator(self._kernel, self.target_id, selector, self._scope, timeout_ms)

    def close(self) -> Any:
        if self._closed:
            return _done() if getattr(self._kernel, "is_async", False) else None
        self._closed = True
        return then(self._kernel.request("target/close", {"targetId": self.target_id}), lambda _r: None)


class WebPage(_Target):
    """A page in the web driver (Playwright by default)."""


class DesktopApp(_Target):
    """An app in the desktop driver (agent-desktop by default), launched by this flow."""
