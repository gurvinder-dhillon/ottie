# SPDX-License-Identifier: Apache-2.0
"""Unit tests for the Apache Airflow Taskwright helper (examples/orchestrators/src/airflow_task.py)."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

MODULE_PATH = Path(__file__).resolve().parents[1] / "src" / "airflow_task.py"
_SPEC = importlib.util.spec_from_file_location("airflow_task", MODULE_PATH)
assert _SPEC is not None and _SPEC.loader is not None
airflow_task: Any = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(airflow_task)


def test_submit_invoice_airflow_task_passes_secret_in_env_only_and_returns_xcom(tmp_path: Path) -> None:
    secret = "tw-airflow-secret-88a1"
    script = tmp_path / "fake_submit.mjs"
    script.write_text(
        "\n".join(
            [
                "const [portal, invoice, amount] = process.argv.slice(2);",
                "const hasSecretInArgv = process.argv.some((a) => a.includes('tw-airflow-secret'));",
                "const hasSecretInEnv = process.env.PORTAL_API_SECRET === 'tw-airflow-secret-88a1';",
                "console.log('ignored-log-line');",
                "console.log(JSON.stringify({",
                "  ok: !hasSecretInArgv && hasSecretInEnv,",
                "  confirmation: `${portal}:${invoice}:${amount}`",
                "}));",
            ]
        ),
        encoding="utf-8",
    )

    result = airflow_task.submit_invoice_airflow_task(
        "http://127.0.0.1:4100",
        "INV-AF-101",
        125.5,
        script_path=script,
        dag_id="finance_daily",
        dag_run_id="scheduled__2026_12_03",
        task_id="submit_invoice",
        api_secret=secret,
    )

    assert result == {
        "trigger": {"kind": "airflow", "id": "finance_daily/scheduled__2026_12_03/submit_invoice"},
        "invoice": "INV-AF-101",
        "confirmation": "http://127.0.0.1:4100:INV-AF-101:125.50",
    }
    assert secret not in json.dumps(result)


def test_run_taskwright_script_raises_on_error_or_empty_output(tmp_path: Path) -> None:
    failing = tmp_path / "fail.mjs"
    failing.write_text(
        "console.log(JSON.stringify({ ok: false, error: 'portal returned 503' })); process.exit(1);\n",
        encoding="utf-8",
    )
    with pytest.raises(RuntimeError, match="portal returned 503"):
        airflow_task.run_taskwright_script(failing, [])

    silent = tmp_path / "silent.mjs"
    silent.write_text("console.error('boom'); process.exit(2);\n", encoding="utf-8")
    with pytest.raises(RuntimeError, match="no JSON output.*boom"):
        airflow_task.run_taskwright_script(silent, [])


def test_airflow_task_cli_entrypoint_reads_context_env(tmp_path: Path) -> None:
    script = tmp_path / "fake_submit.mjs"
    script.write_text(
        "const [, invoice] = process.argv.slice(2);\n"
        "console.log(JSON.stringify({ ok: true, confirmation: `OK-${invoice}` }));\n",
        encoding="utf-8",
    )
    env = {
        **os.environ,
        "AIRFLOW_CTX_DAG_ID": "ap_batch",
        "AIRFLOW_CTX_DAG_RUN_ID": "manual__42",
        "AIRFLOW_CTX_TASK_ID": "post_inv",
    }
    proc = subprocess.run(
        [sys.executable, str(MODULE_PATH), str(script), "http://127.0.0.1:4100", "INV-CLI-7", "99.9"],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    parsed = json.loads(proc.stdout.strip())
    assert parsed == {
        "trigger": {"kind": "airflow", "id": "ap_batch/manual__42/post_inv"},
        "invoice": "INV-CLI-7",
        "confirmation": "OK-INV-CLI-7",
    }
