# SPDX-License-Identifier: Apache-2.0
"""Function-style steps (#232) on the real kernel: the ADR-004 contract suite, strict.

Ported from packages/sdk-ts/src/steps.crash.test.ts. Needs the kernel built (``pnpm build``), not Chromium, so CI
runs it in the Python unit tests. The function-style flow on the web fixture needs Chromium and lives in
test_kernel.py, which CI runs in the browser part.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from .conftest import REPO


def test_function_style_steps_pass_the_adr_004_crash_test_strict(kernel_env: Path) -> None:
    """Every step x every crash point: SIGKILL, restart, run again, and check the external system's side effects."""
    crash_test = REPO / "packages" / "journal" / "contract" / "crash-test.mjs"
    runner = Path(__file__).parent / "steps_contract_runner.mjs"
    done = subprocess.run(
        ["node", str(crash_test), str(runner), "python-steps"],
        env={**os.environ, "OTTIE_PYTHON": sys.executable},
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    lines = [line for line in done.stdout.splitlines() if line.startswith(("PASS ", "FAIL "))]
    assert done.returncode == 0, done.stdout + done.stderr
    assert [line for line in lines if line.startswith("FAIL")] == []
    assert len(lines) == 21  # the no-crash baseline and 5 steps x 4 crash points
