# SPDX-License-Identifier: Apache-2.0
"""The kernel process: the TypeScript kernel as a child process, spoken to in JSON-RPC 2.0, one message per line.

How the kernel is found, in order:
  1. ``TASKWRIGHT_KERNEL``: a kernel executable, or a ``.js``/``.mjs`` CLI entry point run with ``node``;
  2. a kernel bundled inside this package (the platform wheels, G-S03);
  3. ``taskwright`` on PATH (the CLI from npm).
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Protocol

from ._errors import KernelError, KernelNotFoundError, kernel_error

#: The kernel protocol version this client speaks (`@taskwright/protocol` kernel-rpc.ts).
PROTOCOL_VERSION = "0.1.0"


class Transport(Protocol):
    """Something that answers kernel requests: the kernel process, or a fake in tests."""

    def request(self, method: str, params: dict[str, Any]) -> Any: ...

    def close(self) -> None: ...


def kernel_command() -> list[str]:
    """The command that starts the kernel (without its arguments)."""
    configured = os.environ.get("TASKWRIGHT_KERNEL")
    if configured:
        if configured.endswith((".js", ".mjs")):
            node = shutil.which("node")
            if not node:
                raise KernelNotFoundError(f"TASKWRIGHT_KERNEL is {configured}, which needs `node` on PATH")
            return [node, configured]
        return [configured]
    bundled = Path(__file__).parent / "_kernel" / ("taskwright-kernel.exe" if os.name == "nt" else "taskwright-kernel")
    if bundled.is_file():
        return [str(bundled)]
    cli = shutil.which("taskwright")
    if cli:
        return [cli]
    raise KernelNotFoundError(
        "no Taskwright kernel found: set TASKWRIGHT_KERNEL to the kernel (or to the CLI's bin.js), "
        "install a wheel that bundles it, or install the CLI so `taskwright` is on PATH"
    )


class KernelProcess:
    """A running kernel. Requests are sent one at a time and answered in order."""

    def __init__(self, cwd: str | os.PathLike[str] | None = None, db: str | None = None, library: bool = False) -> None:
        args = [
            *kernel_command(),
            "kernel",
            "--stdio",
            *(["--db", db] if db else []),
            *(["--library"] if library else []),
        ]
        self._proc = subprocess.Popen(  # noqa: S603 - the command is the kernel, never user input
            args,
            cwd=cwd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self._next_id = 0
        self._lock = threading.Lock()
        hello = self.request("kernel/hello", {"client": "taskwright-python", "protocolVersion": PROTOCOL_VERSION})
        if hello.get("protocolVersion") != PROTOCOL_VERSION:
            self.close()
            raise KernelError(
                f"the kernel speaks protocol {hello.get('protocolVersion')}, this SDK speaks {PROTOCOL_VERSION}",
                "INVALID",
            )
        self.drivers: list[str] = list(hello.get("drivers", []))

    def request(self, method: str, params: dict[str, Any]) -> Any:
        with self._lock:
            if self._proc.stdin is None or self._proc.stdout is None or self._proc.poll() is not None:
                raise KernelError("the kernel process has exited", "INVALID")
            self._next_id += 1
            request_id = self._next_id
            self._proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}))
            self._proc.stdin.write("\n")
            self._proc.stdin.flush()
            line = self._proc.stdout.readline()
            if not line:
                raise KernelError("the kernel closed the connection", "INVALID")
            reply = json.loads(line)
        if reply.get("id") != request_id:
            raise KernelError(f"out-of-order reply from the kernel: {reply.get('id')} for {request_id}", "INVALID")
        if "error" in reply:
            error = reply["error"]
            data = error.get("data") or {}
            raise kernel_error(str(error.get("message", "kernel error")), data.get("code"))
        return reply.get("result")

    def close(self) -> None:
        """Closes stdin: the kernel closes every page and app it opened, then exits."""
        if self._proc.poll() is None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
                self._proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait()


class AsyncKernelProcess:
    """A running kernel for asyncio code. Start it with ``await AsyncKernelProcess.start(...)``."""

    def __init__(self, proc: asyncio.subprocess.Process) -> None:
        self._proc = proc
        self._next_id = 0
        self._lock = asyncio.Lock()
        self.drivers: list[str] = []
        #: Marks the transport as asynchronous: its `request` returns an awaitable.
        self.is_async = True

    @classmethod
    async def start(
        cls, cwd: str | os.PathLike[str] | None = None, db: str | None = None, library: bool = False
    ) -> AsyncKernelProcess:
        args = [
            *kernel_command(),
            "kernel",
            "--stdio",
            *(["--db", db] if db else []),
            *(["--library"] if library else []),
        ]
        proc = await asyncio.create_subprocess_exec(
            *args, cwd=cwd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=None
        )
        kernel = cls(proc)
        hello = await kernel.request(
            "kernel/hello", {"client": "taskwright-python-async", "protocolVersion": PROTOCOL_VERSION}
        )
        if hello.get("protocolVersion") != PROTOCOL_VERSION:
            await kernel.close()
            raise KernelError(
                f"the kernel speaks protocol {hello.get('protocolVersion')}, this SDK speaks {PROTOCOL_VERSION}",
                "INVALID",
            )
        kernel.drivers = list(hello.get("drivers", []))
        return kernel

    async def request(self, method: str, params: dict[str, Any]) -> Any:
        async with self._lock:
            if self._proc.stdin is None or self._proc.stdout is None or self._proc.returncode is not None:
                raise KernelError("the kernel process has exited", "INVALID")
            self._next_id += 1
            request_id = self._next_id
            message = json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
            self._proc.stdin.write(message.encode("utf-8") + b"\n")
            await self._proc.stdin.drain()
            line = await self._proc.stdout.readline()
            if not line:
                raise KernelError("the kernel closed the connection", "INVALID")
            reply = json.loads(line)
        if reply.get("id") != request_id:
            raise KernelError(f"out-of-order reply from the kernel: {reply.get('id')} for {request_id}", "INVALID")
        if "error" in reply:
            error = reply["error"]
            data = error.get("data") or {}
            raise kernel_error(str(error.get("message", "kernel error")), data.get("code"))
        return reply.get("result")

    async def close(self) -> None:
        """Closes stdin: the kernel closes every page and app it opened, then exits."""
        if self._proc.returncode is None:
            if self._proc.stdin:
                self._proc.stdin.close()
            try:
                await asyncio.wait_for(self._proc.wait(), timeout=30)
            except TimeoutError:
                self._proc.kill()
                await self._proc.wait()
