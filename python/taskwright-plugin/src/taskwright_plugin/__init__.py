"""Write Taskwright plugins in Python (ADR-003, ADR-006).

A plugin runs as a separate process and speaks newline-delimited JSON-RPC 2.0 over stdio. This helper
covers the handshake, shutdown and service calls, so a plugin is a few lines::

    from taskwright_plugin import define_plugin, service

    class Documents:
        def parse(self, path):
            return {"text": open(path).read()}

    define_plugin("acme-docs", "1.0.0", services=[service("documents", "1.0.0", Documents())]).serve()

Standard library only. Logging goes to stderr; stdout carries protocol messages only.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import re
import sys
import traceback
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import IO, Any

__all__ = ["PROTOCOL_VERSION", "Plugin", "PluginError", "Service", "define_plugin", "service"]

PROTOCOL_VERSION = "0.1.0"

_SERVICE_NAME = re.compile(r"^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$")
_PLUGIN_ID = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
_SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
_METHOD = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")

# JSON-RPC error codes (mirrors JSON_RPC_ERROR_CODES in @taskwright/protocol).
_METHOD_NOT_FOUND = -32601
_INVALID_PARAMS = -32602
_INTERNAL_ERROR = -32603


class PluginError(Exception):
    """Raise from a service method to return a clean error message to the kernel."""


@dataclass(frozen=True)
class Service:
    name: str
    contract_version: str
    methods: dict[str, Callable[..., Any]] = field(repr=False)

    def descriptor(self) -> dict[str, Any]:
        return {"name": self.name, "contractVersion": self.contract_version, "methods": list(self.methods)}


def service(name: str, contract_version: str, implementation: Any) -> Service:
    """Declares a service. Public methods of `implementation` (or the callables of a dict) become its methods."""
    if not _SERVICE_NAME.match(name):
        raise ValueError(f"service name {name!r} must be lowercase segments separated by '.'")
    if not _SEMVER.match(contract_version):
        raise ValueError(f"contract version {contract_version!r} is not a semantic version")
    if isinstance(implementation, dict):
        methods = {k: v for k, v in implementation.items() if callable(v)}
    else:
        methods = {
            k: getattr(implementation, k)
            for k in dir(implementation)
            if not k.startswith("_") and callable(getattr(implementation, k))
        }
    bad = [k for k in methods if not _METHOD.match(k)]
    if bad:
        raise ValueError(f"invalid method names: {bad}")
    if not methods:
        raise ValueError(f"service {name!r} has no methods")
    return Service(name, contract_version, methods)


@dataclass
class Plugin:
    id: str
    version: str
    services: tuple[Service, ...] = ()
    replaces: tuple[str, ...] = ()

    def manifest(self) -> dict[str, Any]:
        manifest: dict[str, Any] = {
            "id": self.id,
            "version": self.version,
            "protocolVersion": PROTOCOL_VERSION,
            "host": "stdio",
            "provides": {},
        }
        if self.services:
            manifest["provides"]["services"] = [s.descriptor() for s in self.services]
        if self.replaces:
            manifest["replaces"] = list(self.replaces)
        return manifest

    def handle(self, message: dict[str, Any]) -> tuple[dict[str, Any] | None, bool]:
        """Handles one request. Returns (response or None for notifications, whether to stop serving)."""
        request_id = message.get("id")
        method = message.get("method")
        params = message.get("params") or {}
        if request_id is None:
            return None, False
        try:
            if method == "plugin/handshake":
                return _result(request_id, {"manifest": self.manifest()}), False
            if method == "plugin/shutdown":
                return _result(request_id, {"ok": True}), True
            if method == "service/call":
                return _result(request_id, {"value": self._call(params)}), False
            return _error(request_id, _METHOD_NOT_FOUND, f"unknown method: {method}"), False
        except _InvalidParams as error:
            return _error(request_id, _INVALID_PARAMS, str(error)), False
        except PluginError as error:
            return _error(request_id, _INTERNAL_ERROR, str(error)), False
        except Exception as error:  # report every failure to the kernel, details to stderr
            traceback.print_exc(file=sys.stderr)
            return _error(request_id, _INTERNAL_ERROR, f"{type(error).__name__}: {error}"), False

    def _call(self, params: dict[str, Any]) -> Any:
        name, method, args = params.get("service"), params.get("method"), params.get("args", [])
        target = next((s for s in self.services if s.name == name), None)
        if target is None:
            raise _InvalidParams(f"this plugin does not provide the service {name!r}")
        fn = target.methods.get(method) if isinstance(method, str) else None
        if fn is None:
            raise _InvalidParams(f"the service {name!r} has no method {method!r}")
        if not isinstance(args, list):
            raise _InvalidParams("args must be a list")
        value = fn(*args)
        if inspect.isawaitable(value):
            value = asyncio.run(_await(value))
        return value

    def serve(self, stdin: IO[str] | None = None, stdout: IO[str] | None = None) -> None:
        """Serves requests until shutdown or end of input."""
        source = stdin if stdin is not None else sys.stdin
        sink = stdout if stdout is not None else sys.stdout
        for line in source:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                continue
            response, stop = self.handle(message)
            if response is not None:
                sink.write(json.dumps(response) + "\n")
                sink.flush()
            if stop:
                return


def define_plugin(
    id: str,  # mirrors definePlugin({ id }) in TypeScript
    version: str,
    services: Iterable[Service] = (),
    replaces: Iterable[str] = (),
) -> Plugin:
    if not _PLUGIN_ID.match(id):
        raise ValueError(f"plugin id {id!r} must be lowercase alphanumeric with '.', '_' or '-'")
    if not _SEMVER.match(version):
        raise ValueError(f"version {version!r} is not a semantic version")
    services = tuple(services)
    names = [s.name for s in services]
    if len(names) != len(set(names)):
        raise ValueError("a plugin cannot provide the same service twice")
    return Plugin(id, version, services, tuple(replaces))


class _InvalidParams(Exception):
    pass


async def _await(value: Any) -> Any:
    return await value


def _result(request_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}
