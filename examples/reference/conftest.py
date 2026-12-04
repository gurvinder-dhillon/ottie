# SPDX-License-Identifier: Apache-2.0
"""Pytest configuration for Python reference automations (PH1-T19)."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[2]
_WORKSPACE_KERNEL = _REPO_ROOT / "packages" / "cli" / "dist" / "bin.js"
if _WORKSPACE_KERNEL.exists():
    os.environ.setdefault("TASKWRIGHT_KERNEL", str(_WORKSPACE_KERNEL))


@pytest.fixture(autouse=True)
def _taskwright_project_config(tmp_path: Path) -> None:
    """Writes a minimal taskwright.config.json into tmp_path so the kernel loads Playwright & env secrets."""
    cfg = {
        "name": "reference-automation",
        "journal": ".taskwright/journal.db",
        "plugins": ["@taskwright/secrets-env", "@taskwright/provider-playwright"],
    }
    (tmp_path / "taskwright.config.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
