"""Stub Python client for the journal RPC (PH0-T05, ADR-004 §2.6). Standard library only.

Step bodies run here, in Python; the kernel's journal (the parent process) decides what to do before each step and
journals each result before the next step starts. It speaks newline-delimited JSON-RPC: requests go to stdout and
replies come back on stdin.

Usage: python3 journal_client.py <run-id> <effects-file>
       KILL_AT=<step>:after-body kills this process with SIGKILL right after that step's side effect.
Exit 0: completed, 3: paused.
"""

import json
import os
import signal
import sys

_next_id = 0


def call(method, params):
    global _next_id
    _next_id += 1
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": _next_id, "method": method, "params": params}) + "\n")
    sys.stdout.flush()
    reply = json.loads(sys.stdin.readline())
    if "error" in reply:
        raise RuntimeError(f"{method}: {reply['error']['message']}")
    return reply["result"]


class Paused(Exception):
    pass


class Run:
    def __init__(self, run_id):
        self.run_id = run_id
        self.seq = 0

    def step(self, name, body, policy=None, check=None):
        policy = dict(policy or {})
        if check is not None:
            policy["check"] = True
        decision = call("journal/stepBegin", {"runId": self.run_id, "seq": self.seq, "name": name, "policy": policy})
        self.seq += 1
        if decision["decision"] == "probe":
            probed = check()
            params = {"runId": self.run_id, "name": name, "done": probed is not None}
            if probed is not None:
                params["result"] = probed
            decision = call("journal/stepProbed", params)
        if decision["decision"] == "replay":
            return decision["result"]
        if decision["decision"] == "pause":
            raise Paused(decision["reason"])
        result = body()
        if os.environ.get("KILL_AT") == f"{name}:after-body":
            os.kill(os.getpid(), signal.SIGKILL)
        call("journal/stepComplete", {"runId": self.run_id, "name": name, "result": result})
        return result


def record(effects, step):
    with open(effects, "a", encoding="utf-8") as f:
        f.write(step + "\n")
        f.flush()
        os.fsync(f.fileno())


def main():
    run_id, effects = sys.argv[1], sys.argv[2]
    begun = call("journal/runBegin", {"runId": run_id})
    if begun["status"] == "completed":
        return 0
    if begun["status"] == "paused":
        return 3
    run = Run(run_id)
    try:
        config = run.step(
            "read-config", lambda: (record(effects, "read-config"), {"currency": "EUR"})[1], {"readOnly": True}
        )
        charge = run.step("charge-card", lambda: (record(effects, "charge-card"), {"charged": 100})[1])
        call("journal/runEnd", {"runId": run_id, "outcome": {"status": "completed", "result": [config, charge]}})
        return 0
    except Paused:
        return 3


if __name__ == "__main__":
    sys.exit(main())
