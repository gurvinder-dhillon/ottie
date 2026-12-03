# SPDX-License-Identifier: Apache-2.0
"""Thin Apache Airflow task helper (ADR-006 §11).

Runs a Taskwright library-mode script (or `taskwright run --json`) as a subprocess, passes secrets
through the environment (never CLI arguments), and returns parsed JSON for Airflow XCom.
Standard library only — drop directly into an Airflow `@task` function.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any


def run_taskwright_script(
    script_path: str | Path,
    args: list[str],
    *,
    env_secrets: dict[str, str] | None = None,
    node_bin: str = "node",
    timeout_s: float = 120.0,
) -> dict[str, Any]:
    """Runs a Taskwright library-mode script and parses its single JSON output line for XCom."""
    env = os.environ.copy()
    if env_secrets:
        env.update(env_secrets)

    proc = subprocess.run(
        [node_bin, str(script_path), *args],
        capture_output=True,
        text=True,
        env=env,
        timeout=timeout_s,
        check=False,
    )
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if not lines:
        raise RuntimeError(f"Taskwright script exited {proc.returncode} with no JSON output: {proc.stderr.strip()}")
    payload = json.loads(lines[-1])
    if proc.returncode != 0 or not payload.get("ok", True):
        raise RuntimeError(f"Taskwright task failed (exit {proc.returncode}): {payload.get('error', proc.stderr)}")
    return payload


def submit_invoice_airflow_task(
    portal_url: str,
    invoice: str,
    amount: float,
    *,
    script_path: str | Path,
    dag_id: str = "invoices",
    dag_run_id: str = "manual",
    task_id: str = "submit_invoice",
    api_secret: str | None = None,
) -> dict[str, Any]:
    """Airflow `@task` body: submits an invoice via Taskwright and returns an XCom-ready dict."""
    secrets = {"PORTAL_API_SECRET": api_secret} if api_secret is not None else None
    result = run_taskwright_script(
        script_path,
        [portal_url, invoice, f"{amount:.2f}"],
        env_secrets=secrets,
    )
    return {
        "trigger": {"kind": "airflow", "id": f"{dag_id}/{dag_run_id}/{task_id}"},
        "invoice": invoice,
        "confirmation": result.get("confirmation"),
    }


if __name__ == "__main__":
    # CLI entrypoint used by tests (secrets stay in process environment, never argv).
    if len(sys.argv) != 5:
        print("usage: airflow_task.py <script_path> <portal_url> <invoice> <amount>", file=sys.stderr)
        sys.exit(2)
    out = submit_invoice_airflow_task(
        sys.argv[2],
        sys.argv[3],
        float(sys.argv[4]),
        script_path=sys.argv[1],
        dag_id=os.environ.get("AIRFLOW_CTX_DAG_ID", "invoices"),
        dag_run_id=os.environ.get("AIRFLOW_CTX_DAG_RUN_ID", "manual"),
        task_id=os.environ.get("AIRFLOW_CTX_TASK_ID", "submit_invoice"),
    )
    print(json.dumps(out))
