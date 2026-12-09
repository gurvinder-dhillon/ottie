# SPDX-License-Identifier: Apache-2.0
"""The ADR-004 contract fixture (packages/journal/contract/fixture.mjs) written with Python function-style steps
(#232), run by the contract suite through steps_contract_runner.mjs. Usage: python steps_contract_flow.py <workdir>.
Exit 0: completed, 3: paused, 1: failed.

KILL_AT=<step>:<point> SIGKILLs the kernel and then this process at that fault point. The journal's own fault hook
lives in the kernel process, so the points are taken at the matching kernel requests instead:
  before-start  before journal/stepBegin          after-start  after a "run" decision, before the body
  after-body    before journal/stepComplete       after-done   after journal/stepComplete
"""

from __future__ import annotations

import json
import os
import signal
import sys
from pathlib import Path
from typing import Any

from ottie import KernelProcess, Runtime, step, step_context, workflow

COMPLETED, PAUSED = 0, 3
workdir = Path(sys.argv[1])
kill_at = os.environ.get("KILL_AT")


def record(name: str, **extra: Any) -> None:
    """One side effect of the external system: an fsync'd JSON line in effects.log, as fixture.mjs writes it."""
    with open(workdir / "effects.log", "a", encoding="utf-8") as log:
        log.write(json.dumps({"step": name, "pid": os.getpid(), **extra}) + "\n")
        log.flush()
        os.fsync(log.fileno())


def has(name: str) -> bool:
    log = workdir / "effects.log"
    return log.exists() and any(json.loads(line)["step"] == name for line in log.read_text().splitlines() if line)


class Crashing:
    """The kernel transport, which crashes the whole run (kernel first, then this process) at KILL_AT."""

    def __init__(self, inner: KernelProcess) -> None:
        self.inner = inner

    def crash(self, name: str, point: str) -> None:
        if kill_at == f"{name}:{point}":
            os.kill(self.inner._proc.pid, signal.SIGKILL)  # noqa: SLF001 - a test seam
            os.kill(os.getpid(), signal.SIGKILL)

    def request(self, method: str, params: dict[str, Any]) -> Any:
        name = params.get("name", "")
        if method == "journal/stepBegin":
            self.crash(name, "before-start")
        if method == "journal/stepComplete":
            self.crash(name, "after-body")
        reply = self.inner.request(method, params)
        if method in ("journal/stepBegin", "journal/stepProbed") and reply.get("decision") == "run":
            self.crash(name, "after-start")
        if method == "journal/stepComplete":
            self.crash(name, "after-done")
        return reply

    def close(self) -> None:
        self.inner.close()


# One named step per fixture step, each with the protection ADR-004 gives its kind.
@step("read-config", read_only=True)
def read_config():
    record("read-config")
    return {"currency": "EUR", "source": "python"}


@step("post-invoice", check=lambda invoice: {"invoice": invoice, "posted": True} if has("post-invoice") else None)
def post_invoice(invoice):
    record("post-invoice")
    return {"invoice": invoice, "posted": True}


@step("notify-api", idempotency_key=lambda invoice: f"notify-{invoice}")
def notify_api(_invoice):
    record("notify-api", key=step_context().idempotency_key)
    return {"notified": True}


@step("submit-payment")
def submit_payment():
    record("submit-payment")
    return {"paid": 100}


@step("read-status", read_only=True)
def read_status():
    record("read-status")
    return {"status": "ok"}


@workflow("contract.fixture")
def fixture_flow(invoice):
    return {
        "read-config": read_config(),
        "post-invoice": post_invoice(invoice),
        "notify-api": notify_api(invoice),
        "submit-payment": submit_payment(),
        "read-status": read_status(),
    }


if __name__ == "__main__":
    kernel = Crashing(KernelProcess(cwd=workdir, db=str(workdir / "journal.db")))
    with Runtime(project="contract", transport=kernel) as runtime:
        outcome = runtime.run(fixture_flow, "INV-1", run_id="run-1")
    if outcome.status == "failed":
        print(f"run failed: {outcome.error}", file=sys.stderr)  # type: ignore[union-attr]
        sys.exit(1)
    sys.exit(COMPLETED if outcome.status == "completed" else PAUSED)
