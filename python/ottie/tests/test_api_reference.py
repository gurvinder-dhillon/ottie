# SPDX-License-Identifier: Apache-2.0
"""The Python API reference page matches the package (PH1-T46)."""

import subprocess
import sys
from pathlib import Path

import ottie

ROOT = Path(__file__).resolve().parents[3]


def test_the_api_reference_is_up_to_date():
    script = ROOT / "python" / "ottie" / "scripts" / "generate_api_reference.py"
    done = subprocess.run([sys.executable, str(script), "--check"], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stdout + done.stderr


def test_every_exported_name_is_in_the_reference():
    page = (ROOT / "docs" / "reference" / "python.md").read_text()
    missing = [name for name in ottie.__all__ if f"### {name}\n" not in page]
    assert not missing, missing
