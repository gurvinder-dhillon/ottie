# SPDX-License-Identifier: Apache-2.0
"""Fixtures for the kernel integration tests: the real kernel (the CLI's bin.js) and the web fixture."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
KERNEL_BIN = REPO / "packages" / "cli" / "dist" / "bin.js"


def kernel_available() -> bool:
    return KERNEL_BIN.is_file() and shutil.which("node") is not None


@pytest.fixture
def kernel_env(monkeypatch: pytest.MonkeyPatch) -> Path:
    """Points the SDK at the repository's kernel. Skips without a build, unless TASKWRIGHT_REQUIRE_KERNEL=1 (CI)."""
    if not kernel_available():
        if os.environ.get("TASKWRIGHT_REQUIRE_KERNEL") == "1":
            pytest.fail(f"the kernel is required but not built: {KERNEL_BIN} (run pnpm build)")
        pytest.skip("the kernel is not built (pnpm build) or node is missing")
    monkeypatch.setenv("TASKWRIGHT_KERNEL", str(KERNEL_BIN))
    return KERNEL_BIN


@pytest.fixture
def project(tmp_path: Path, kernel_env: Path) -> Path:
    """A project made by `taskwright init`: the journal, environment secrets and the Playwright driver."""
    subprocess.run(["node", str(kernel_env), "init"], cwd=tmp_path, check=True, capture_output=True)
    return tmp_path


class WebFixture:
    def __init__(self, proc: subprocess.Popen[str]) -> None:
        self._proc = proc
        assert proc.stdout is not None
        self.url: str = json.loads(proc.stdout.readline())["url"]

    def submissions(self) -> list[dict[str, object]]:
        assert self._proc.stdin is not None and self._proc.stdout is not None
        self._proc.stdin.write("submissions\n")
        self._proc.stdin.flush()
        return list(json.loads(self._proc.stdout.readline()))


@pytest.fixture
def web_fixture(kernel_env: Path) -> Iterator[WebFixture]:
    proc = subprocess.Popen(
        ["node", str(Path(__file__).parent / "web_fixture.mjs"), str(REPO)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        yield WebFixture(proc)
    finally:
        assert proc.stdin is not None
        proc.stdin.close()
        proc.wait(timeout=30)
