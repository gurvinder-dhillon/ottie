#!/usr/bin/env python3
"""Reference Python stdio driver plugin for Taskwright (PH0-T17, ADR-003).

Drives an in-memory fixture application over JSON-RPC 2.0 on stdio and passes
the exact same Provider TCK v0 suite as TypeScript in-process drivers.
"""

from __future__ import annotations

from typing import Any

from taskwright_plugin import Driver, define_plugin

TARGET: dict[str, Any] = {
    "id": "py-fixture-1",
    "kind": "custom",
    "appName": "python-fixture-app",
    "title": "Python Fixture App",
}


class PythonFixtureDriver(Driver):
    id = "python-fixture-driver"
    capabilities = {
        "backgroundActions": True,
        "skeletonDrill": False,
        "nativeQueryPushdown": False,
        "screenshots": False,
    }

    def __init__(self) -> None:
        self._generation = 0
        self._note = ""
        self._saved: str | None = None

    def _ref(self, key: str) -> str:
        return f"@py-{self._generation}:{key}"

    def can_handle(self, target: dict[str, Any]) -> int:
        return 100 if target.get("appName") == TARGET["appName"] else 0

    def list_targets(self) -> list[dict[str, Any]]:
        return [TARGET]

    def snapshot(self, target_id: str, opts: dict[str, Any] | None = None) -> dict[str, Any]:
        if target_id != TARGET["id"]:
            raise ValueError(f"Unknown target {target_id!r}")
        states = {"enabled": True, "visible": True, "focused": False}
        children: list[dict[str, Any]] = [
            {
                "ref": self._ref("note"),
                "role": "textbox",
                "name": "Note",
                "value": self._note,
                "states": states,
                "hasChildren": False,
            },
            {
                "ref": self._ref("save"),
                "role": "button",
                "name": "Save",
                "states": states,
                "hasChildren": False,
            },
        ]
        if self._saved is not None:
            children.append(
                {
                    "ref": self._ref("status"),
                    "role": "text",
                    "name": f"Saved: {self._saved}",
                    "states": states,
                    "hasChildren": False,
                }
            )
        return {
            "snapshotId": f"py-snap-{self._generation}",
            "root": {
                "ref": self._ref("window"),
                "role": "window",
                "name": "Python Fixture App",
                "states": states,
                "hasChildren": True,
                "children": children,
            },
        }

    def perform(self, target_id: str, ref: str, action: dict[str, Any]) -> dict[str, Any]:
        if target_id != TARGET["id"]:
            return {
                "ok": False,
                "error": {
                    "code": "TARGET_NOT_FOUND",
                    "message": f"Unknown target {target_id!r}",
                    "retryable": False,
                },
            }

        expected_prefix = f"@py-{self._generation}:"
        if not ref.startswith(expected_prefix):
            return {
                "ok": False,
                "error": {
                    "code": "STALE_REF",
                    "message": f"Ref {ref!r} is from an old snapshot (current generation: {self._generation})",
                    "retryable": True,
                },
            }

        element = ref.split(":", 1)[1]
        kind = action.get("kind")

        if element == "note" and kind == "fill" and isinstance(action.get("value"), str):
            self._note = action["value"]
            return {"ok": True}

        if element == "save" and kind == "click":
            self._saved = self._note
            self._generation += 1
            return {"ok": True}

        return {
            "ok": False,
            "error": {
                "code": "UNSUPPORTED_ACTION",
                "message": f"Action {kind!r} is not supported on {element!r}",
                "retryable": False,
            },
        }


if __name__ == "__main__":
    define_plugin("python-fixture-driver", "0.1.0", driver=PythonFixtureDriver()).serve()
