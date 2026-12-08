# SPDX-License-Identifier: Apache-2.0
"""Library mode (PH1-T01 slice 3, matching the TypeScript SDK's PH1-T35): drive one page or app from any Python code
(a script, a UiPath "Invoke Python Method", a LangGraph node) with no runtime, journal or configuration::

    from ottie import secrets, web

    with web.open("https://portal.example/invoices/new") as page:
        page.locator("id=invoice-number").fill("INV-1")
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))  # from the environment by default
        page.locator("role=button[name='Submit Invoice']").click()
        print(page.locator("id=submission-status").text_content())

Each page or app gets a private kernel in library mode: environment secrets, the driver loaded on first use, and no
files left behind. Closing it (or leaving the ``with`` block) closes the page or app and stops that kernel. Nothing is
journaled, so an interrupted call starts over: use ``workflow`` and ``Runtime`` when you need that.
"""

from __future__ import annotations

import os
from typing import Any

from ._kernel import AsyncKernelProcess, KernelProcess
from ._targets import DesktopApp, WebPage, _RunScope

_NO_RUN = _RunScope(None, lambda: None)


def _launch_params(
    app: str,
    args: list[str] | None,
    env: dict[str, str] | None,
    cwd: str | None,
    timeout_ms: int | None,
    driver_id: str | None = None,
    driver_options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    params: dict[str, Any] = {"app": app}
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
    return params


class LibraryPage(WebPage):
    """A web page opened in library mode. Close it, or use ``with``, to close the browser and its kernel."""

    def __enter__(self) -> LibraryPage:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        try:
            super().close()
        finally:
            self._kernel.close()


class LibraryApp(DesktopApp):
    """A desktop app launched in library mode. Close it, or use ``with``, to quit the app and stop its kernel."""

    def __enter__(self) -> LibraryApp:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        try:
            super().close()
        finally:
            self._kernel.close()


class AsyncLibraryPage(WebPage):
    """The asyncio version of ``LibraryPage``: ``async with await web.open_async(url) as page``."""

    async def __aenter__(self) -> AsyncLibraryPage:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.close()

    async def close(self) -> None:  # type: ignore[override]
        try:
            await super().close()
        finally:
            await self._kernel.close()


class AsyncLibraryApp(DesktopApp):
    """The asyncio version of ``LibraryApp``."""

    async def __aenter__(self) -> AsyncLibraryApp:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.close()

    async def close(self) -> None:  # type: ignore[override]
        try:
            await super().close()
        finally:
            await self._kernel.close()


class _Web:
    @staticmethod
    def open(url: str, *, cwd: str | os.PathLike[str] | None = None) -> LibraryPage:
        """Opens ``url`` in a new browser page, with no runtime or configuration."""
        kernel = KernelProcess(cwd=cwd, library=True)
        try:
            reply = kernel.request("target/openWeb", {"url": url})
        except BaseException:
            kernel.close()
            raise
        return LibraryPage(kernel, reply["targetId"], reply["kind"], _NO_RUN)

    @staticmethod
    async def open_async(url: str, *, cwd: str | os.PathLike[str] | None = None) -> AsyncLibraryPage:
        """The asyncio version of ``open``."""
        kernel = await AsyncKernelProcess.start(cwd=cwd, library=True)
        try:
            reply = await kernel.request("target/openWeb", {"url": url})
        except BaseException:
            await kernel.close()
            raise
        return AsyncLibraryPage(kernel, reply["targetId"], reply["kind"], _NO_RUN)


class _Desktop:
    @staticmethod
    def launch(
        app: str,
        *,
        args: list[str] | None = None,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_ms: int | None = None,
        driver_id: str | None = None,
        driver_options: dict[str, Any] | None = None,
    ) -> LibraryApp:
        """Launches ``app`` (a bundle id, name or path), never attaching to an instance already open (AGENTS.md
        §7). Close it, or use ``with``, to quit it. ``driver_id`` picks another desktop driver (for example
        ``"provider-java"``), with ``driver_options`` for that driver."""
        kernel = KernelProcess(library=True)
        try:
            reply = kernel.request(
                "target/launchDesktop", _launch_params(app, args, env, cwd, timeout_ms, driver_id, driver_options)
            )
        except BaseException:
            kernel.close()
            raise
        return LibraryApp(kernel, reply["targetId"], reply["kind"], _NO_RUN)

    @staticmethod
    async def launch_async(
        app: str,
        *,
        args: list[str] | None = None,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_ms: int | None = None,
        driver_id: str | None = None,
        driver_options: dict[str, Any] | None = None,
    ) -> AsyncLibraryApp:
        """The asyncio version of ``launch``."""
        kernel = await AsyncKernelProcess.start(library=True)
        try:
            reply = await kernel.request(
                "target/launchDesktop", _launch_params(app, args, env, cwd, timeout_ms, driver_id, driver_options)
            )
        except BaseException:
            await kernel.close()
            raise
        return AsyncLibraryApp(kernel, reply["targetId"], reply["kind"], _NO_RUN)


web = _Web()
desktop = _Desktop()
