"""End-to-end checks for G-S03 on the current platform, using only the Python standard library.

For each delivery option it installs the wheel into a fresh virtualenv and calls the kernel through
`taskwright.hello()`. Option B is served by a local HTTP server standing in for GitHub Releases, so the
download, checksum, cache, offline and air-gapped paths can all be tested without network access.
On macOS it also checks code signing and Gatekeeper quarantine behaviour.

Usage (after scripts/build.mjs and scripts/build_wheels.py):  python3 -I scripts/e2e.py [--gatekeeper-dialog]
  --gatekeeper-dialog  also run a quarantined copy on macOS (Gatekeeper shows a dialog on screen)
Writes results/e2e-<platform>.json; exits non-zero if any check fails.
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_wheels import PLATFORM_TAGS, build_download  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
IS_MAC = sys.platform == "darwin"
TARGET = {"darwin": "darwin-arm64", "linux": "linux-x64", "win32": "win-x64"}[sys.platform]
EXE_SUFFIX = ".exe" if sys.platform == "win32" else ""
RUNS = 5

checks: list[dict] = []
timings: dict[str, dict] = {}
work = Path(tempfile.mkdtemp(prefix="tw-g-s03-"))


def check(name: str, ok: bool, detail: str = "") -> bool:
    checks.append({"name": name, "ok": bool(ok), "detail": detail})
    print(f"{'PASS' if ok else 'FAIL'}  {name}{'  — ' + detail if detail else ''}")
    return bool(ok)


def venv(name: str) -> Path:
    path = work / name
    subprocess.run([sys.executable, "-m", "venv", str(path)], check=True)
    return path / ("Scripts" if sys.platform == "win32" else "bin") / ("python.exe" if sys.platform == "win32" else "python")


def pip_install(python: Path, wheel: Path) -> None:
    subprocess.run([str(python), "-m", "pip", "install", "-q", "--no-index", "--no-deps", str(wheel)], check=True)


def run_py(python: Path, code: str, env: dict | None = None) -> subprocess.CompletedProcess:
    return subprocess.run([str(python), "-c", code], capture_output=True, text=True, env={**os.environ, **(env or {})}, timeout=120)


def cli(python: Path, *args: str, env: dict | None = None) -> subprocess.CompletedProcess:
    return subprocess.run([str(python), "-m", "taskwright", *args], capture_output=True, text=True, env={**os.environ, **(env or {})}, timeout=180)


def hello_timings(python: Path, label: str, env: dict | None = None) -> dict | None:
    """Calls hello() RUNS times in fresh interpreters; returns the last result and records timings."""
    code = "import json, time, taskwright; t=time.perf_counter(); r=taskwright.hello(); print(json.dumps([r, (time.perf_counter()-t)*1000]))"
    samples, result = [], None
    for _ in range(RUNS):
        proc = run_py(python, code, env)
        if proc.returncode != 0:
            check(f"{label}: hello() succeeds", False, proc.stderr.strip()[-300:])
            return None
        result, ms = json.loads(proc.stdout)
        samples.append(ms)
    timings[label] = {"firstMs": round(samples[0]), "medianMs": round(statistics.median(samples[1:])), "runs": RUNS}
    return result


def quarantined(path: Path) -> bool:
    if not IS_MAC:
        return False
    return subprocess.run(["xattr", "-p", "com.apple.quarantine", str(path)], capture_output=True).returncode == 0


def installed_kernel(python: Path, env: dict | None = None) -> Path:
    return Path(run_py(python, "import taskwright; print(taskwright.kernel_path())", env).stdout.strip())


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args) -> None:  # keep test output readable
        pass


class Server:
    """Serves dist/exe over HTTP on 127.0.0.1, standing in for GitHub Releases."""

    def __init__(self, directory: Path):
        handler = functools.partial(QuietHandler, directory=str(directory))
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


# ----------------------------------------------------------------------------------------------
# Option A: kernel bundled in a platform wheel


def option_a(runtime: str) -> None:
    label = f"A/{runtime}"
    wheel = ROOT / "dist" / "wheels" / runtime / f"taskwright-0.0.0-py3-none-{PLATFORM_TAGS[TARGET]}.whl"
    python = venv(f"a-{runtime}")
    t = time.perf_counter()
    pip_install(python, wheel)
    timings[f"{label} pip install"] = {"ms": round((time.perf_counter() - t) * 1000)}
    kernel = installed_kernel(python)
    KERNELS[label] = kernel
    check(f"{label}: kernel installed inside the package", kernel.is_file() and "site-packages" in str(kernel), str(kernel.name))
    check(f"{label}: executable bit survives pip", os.access(kernel, os.X_OK))
    if IS_MAC:
        check(f"{label}: pip does not set the quarantine attribute", not quarantined(kernel))
    result = hello_timings(python, label)
    if result:
        check(f"{label}: hello() round trip through the bundled kernel", result.get("greeting") == "hello, python", result.get("runtime", ""))


# ----------------------------------------------------------------------------------------------
# Option B: small wheel + `taskwright install`


def option_b() -> None:
    label = "B/download"
    exe_dir = ROOT / "dist" / "exe"
    executables = {
        t: exe_dir / f"node-{t}{'.exe' if t.startswith('win') else ''}"
        for t in PLATFORM_TAGS
        if (exe_dir / f"node-{t}{'.exe' if t.startswith('win') else ''}").is_file()
    }
    server = Server(exe_dir)
    try:
        wheel = build_download(executables, server.url, work / "wheel-b")
        python = venv("b")
        pip_install(python, wheel)
        cache = work / "cache-b"
        env = {"TASKWRIGHT_CACHE": str(cache)}

        before = cli(python, "hello", env=env)
        check(f"{label}: before install, hello fails with a clear hint", before.returncode == 1 and "taskwright install" in before.stderr, before.stderr.strip()[:120])

        t = time.perf_counter()
        installed = cli(python, "install", env=env)
        timings[f"{label} taskwright install"] = {"ms": round((time.perf_counter() - t) * 1000)}
        check(f"{label}: `taskwright install` downloads and verifies the kernel", installed.returncode == 0, installed.stderr.strip()[:200])
        kernel = installed_kernel(python, env)
        KERNELS[label] = kernel
        check(f"{label}: kernel cached per version and platform", kernel.is_file() and str(cache) in str(kernel), str(kernel.relative_to(cache)) if kernel.is_file() else "")
        if IS_MAC:
            check(f"{label}: urllib download does not set the quarantine attribute", not quarantined(kernel))
        result = hello_timings(python, label, env)
        if result:
            check(f"{label}: hello() round trip through the downloaded kernel", result.get("greeting") == "hello, python")

        mtime = kernel.stat().st_mtime_ns
        again = cli(python, "install", env=env)
        check(f"{label}: second install reuses the verified cache", again.returncode == 0 and kernel.stat().st_mtime_ns == mtime)

        # Tampered download: the server returns a different file than the manifest pins.
        bad_dir = work / "bad-server"
        bad_dir.mkdir()
        shutil.copy(exe_dir / f"bun-{TARGET}{EXE_SUFFIX}", bad_dir / f"node-{TARGET}{EXE_SUFFIX}")
        bad = Server(bad_dir)
        try:
            tampered = build_download(executables, bad.url, work / "wheel-b-tampered")
            py_t = venv("b-tampered")
            pip_install(py_t, tampered)
            env_t = {"TASKWRIGHT_CACHE": str(work / "cache-tampered")}
            res = cli(py_t, "install", env=env_t)
            leftovers = list((work / "cache-tampered").rglob("*")) if (work / "cache-tampered").exists() else []
            files_left = [p for p in leftovers if p.is_file()]
            check(f"{label}: tampered download is rejected and nothing is cached", res.returncode == 1 and "checksum mismatch" in res.stderr and not files_left, res.stderr.strip()[:120])
        finally:
            bad.stop()

        # Offline: the server is gone.
        offline_url = server.url
        server.stop()
        server = None
        py_o = venv("b-offline")
        pip_install(py_o, build_download(executables, offline_url, work / "wheel-b-offline"))
        res = cli(py_o, "install", env={"TASKWRIGHT_CACHE": str(work / "cache-offline")})
        check(f"{label}: offline install fails cleanly and points to TASKWRIGHT_KERNEL", res.returncode == 1 and "TASKWRIGHT_KERNEL" in res.stderr, res.stderr.strip()[:140])

        # Air-gapped: kernel copied over by hand, no download at all.
        manual = work / "airgap" / f"taskwright-kernel{EXE_SUFFIX}"
        manual.parent.mkdir()
        shutil.copy2(kernel, manual)
        env_a = {"TASKWRIGHT_CACHE": str(work / "cache-airgap"), "TASKWRIGHT_KERNEL": str(manual)}
        result = hello_timings(py_o, f"{label} air-gapped", env_a)
        check(f"{label}: air-gapped install works via TASKWRIGHT_KERNEL with no network", bool(result) and result.get("greeting") == "hello, python")
    finally:
        if server:
            server.stop()


# ----------------------------------------------------------------------------------------------
# Windows: Mark of the Web (Zone.Identifier) and Defender

KERNELS: dict[str, Path] = {}  # label -> installed kernel path, filled by the option A/B checks


def zone_identifier(path: Path) -> str | None:
    """Contents of the Zone.Identifier alternate data stream (the Mark of the Web), if present."""
    try:
        return Path(f"{path}:Zone.Identifier").read_text(errors="replace").strip()
    except OSError:
        return None


def windows_security() -> dict:
    findings = {}
    for label, kernel in KERNELS.items():
        marked = zone_identifier(kernel)
        findings[f"{label}: Mark of the Web"] = marked or "absent"
        check(f"{label}: installed kernel has no Mark of the Web (no SmartScreen prompt path)", marked is None, marked or "")
    # A kernel that does carry the mark, as if downloaded with a browser: does it still start from code?
    src = next(iter(KERNELS.values()), None)
    if src:
        marked_copy = work / "motw-kernel.exe"
        shutil.copy2(src, marked_copy)
        Path(f"{marked_copy}:Zone.Identifier").write_text("[ZoneTransfer]\r\nZoneId=3\r\n")
        try:
            res = run_kernel(marked_copy)
            findings["kernel with Mark of the Web, started from code"] = f"exit {res.returncode}"
        except (subprocess.TimeoutExpired, OSError) as error:
            findings["kernel with Mark of the Web, started from code"] = f"blocked: {error}"
        print(f"INFO  Windows: kernel with Mark of the Web -> {findings['kernel with Mark of the Web, started from code']}")
    return findings


# ----------------------------------------------------------------------------------------------
# macOS: signing and Gatekeeper


def run_kernel(path: Path) -> subprocess.CompletedProcess:
    request = '{"jsonrpc":"2.0","id":1,"method":"hello"}\n{"jsonrpc":"2.0","id":2,"method":"shutdown"}\n'
    return subprocess.run([str(path)], input=request, capture_output=True, text=True, timeout=60)


def macos_gatekeeper() -> dict:
    findings = {}
    src = ROOT / "dist" / "exe" / "node-darwin-arm64"

    unsigned = work / "gk-unsigned"
    shutil.copy2(src, unsigned)
    subprocess.run(["codesign", "--remove-signature", str(unsigned)], check=True)
    res = run_kernel(unsigned)
    findings["unsigned"] = f"exit {res.returncode}"
    check("macOS: an unsigned single executable is killed at launch (so signing is mandatory)", res.returncode == -9, findings["unsigned"])

    adhoc = work / "gk-adhoc"
    shutil.copy2(src, adhoc)
    res = run_kernel(adhoc)
    findings["adhoc"] = f"exit {res.returncode}"
    check("macOS: an ad-hoc signed executable runs when not quarantined", res.returncode == 0, findings["adhoc"])

    assess = subprocess.run(["spctl", "--assess", "--type", "execute", str(adhoc)], capture_output=True, text=True)
    findings["spctl ad-hoc"] = (assess.stderr or assess.stdout).strip().split(":")[-1].strip()

    # Opt-in: macOS shows a "Not Opened ... Move to Trash" dialog on the developer's screen for this case.
    # Recorded result (2026-12-01): the ad-hoc signed, quarantined copy is killed at launch.
    key = "adhoc + quarantine (as if downloaded by a browser)"
    if "--gatekeeper-dialog" not in sys.argv:
        findings[key] = "skipped (pass --gatekeeper-dialog; it pops up a dialog). Last result: killed (exit -9)"
        print(f"SKIP  macOS: {key} — {findings[key]}")
        return findings
    quarantined_copy = work / "gk-quarantined"
    shutil.copy2(src, quarantined_copy)
    stamp = format(int(time.time()), "x")
    subprocess.run(["xattr", "-w", "com.apple.quarantine", f"0083;{stamp};Safari;", str(quarantined_copy)], check=True)
    try:
        res = run_kernel(quarantined_copy)
        findings[key] = f"exit {res.returncode} {res.stderr.strip()[:120]}"
    except subprocess.TimeoutExpired:
        findings[key] = "blocked (no response; Gatekeeper prompt)"
    print(f"INFO  macOS: {key} -> {findings[key]}")
    return findings


# ----------------------------------------------------------------------------------------------


def main() -> int:
    results: dict = {
        "spike": "G-S03",
        "platform": f"{platform.system()} {platform.release()} {platform.machine()}",
        "python": platform.python_version(),
    }
    try:
        option_a("node")
        option_a("bun")
        option_b()
        if IS_MAC:
            results["gatekeeper"] = macos_gatekeeper()
        if sys.platform == "win32":
            results["windows"] = windows_security()
    finally:
        shutil.rmtree(work, ignore_errors=True)
    results["timings"] = timings
    results["checks"] = checks
    results["passed"] = sum(c["ok"] for c in checks)
    results["failed"] = len(checks) - results["passed"]
    out = ROOT / "results" / f"e2e-{TARGET}.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(results, indent=2) + "\n")
    print(f"\n{results['passed']} passed, {results['failed']} failed -> {out}")
    for label, value in timings.items():
        print(f"  {label}: {value}")
    return 1 if results["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
