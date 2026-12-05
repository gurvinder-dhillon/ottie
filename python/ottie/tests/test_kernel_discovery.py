# SPDX-License-Identifier: Apache-2.0
"""How the Python SDK finds the kernel (ADR-001 amendment of 2026-12-03): the CLI from npm, or OTTIE_KERNEL;
and when there is none, the exact commands to install it. No Node needed for these tests."""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest
from ottie import KernelNotFoundError, Runtime
from ottie._kernel import KERNEL_MISSING, kernel_command


def fake_executable(folder: Path, name: str) -> Path:
    path = folder / name
    path.write_text("#!/bin/sh\nexit 0\n")
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


def test_without_a_kernel_the_sdk_names_the_exact_install_commands(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("OTTIE_KERNEL", raising=False)
    monkeypatch.setenv("PATH", str(tmp_path))  # no ottie, no node
    with pytest.raises(KernelNotFoundError) as raised:
        Runtime()
    message = str(raised.value)
    assert message == KERNEL_MISSING
    assert "Node.js 22.18 or later" in message
    assert "npm install -g ottie @ottie-ai/provider-playwright" in message
    assert "ottie doctor" in message and "OTTIE_KERNEL" in message


def test_a_js_kernel_needs_node_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OTTIE_KERNEL", "/opt/ottie/bin.js")
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(KernelNotFoundError, match="needs `node` on PATH"):
        kernel_command()
    fake_executable(tmp_path, "node")
    assert kernel_command() == [str(tmp_path / "node"), "/opt/ottie/bin.js"]


def test_the_cli_on_path_is_the_kernel_and_ottie_kernel_wins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OTTIE_KERNEL", raising=False)
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ.get("PATH", ""))
    cli = fake_executable(tmp_path, "ottie")
    assert kernel_command() == [str(cli)]
    monkeypatch.setenv("OTTIE_KERNEL", "/opt/kernel")
    assert kernel_command() == ["/opt/kernel"]
