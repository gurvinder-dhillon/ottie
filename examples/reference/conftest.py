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
    os.environ.setdefault("OTTIE_KERNEL", str(_WORKSPACE_KERNEL))


@pytest.fixture(autouse=True)
def _ottie_project_config(tmp_path: Path) -> None:
    """Writes a minimal ottie.config.json into tmp_path so the kernel loads Playwright & env secrets."""
    cfg = {
        "name": "reference-automation",
        "journal": ".ottie/journal.db",
        "plugins": ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright"],
    }
    (tmp_path / "ottie.config.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
