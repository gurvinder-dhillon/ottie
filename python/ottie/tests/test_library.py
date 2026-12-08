# SPDX-License-Identifier: Apache-2.0
"""Python library mode on the real kernel (PH1-T01 slice 3): a page from any Python code, no runtime or project.

Runs in the ci job's browser steps with OTTIE_REQUIRE_KERNEL=1 (Chromium on the repository's web fixture). The macOS
case runs on a Mac and takes the same machine-wide desktop lock as the TypeScript macOS tests.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import pytest
from ottie import LocatorTimeoutError, secrets, web

SECRET = "tw-python-library-secret-2c7d41"
EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "submit_invoice.py"


def child_processes() -> list[int]:
    """Processes started by this test process (a kernel, and through it a browser, while a page is open)."""
    out = subprocess.run(["pgrep", "-P", str(os.getpid())], capture_output=True, text=True)
    return [int(pid) for pid in out.stdout.split()]


def wait_for_no_children(before: list[int], timeout_s: float = 10) -> list[int]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        extra = [p for p in child_processes() if p not in before]
        if not extra:
            return []
        time.sleep(0.1)
    return [p for p in child_processes() if p not in before]


def test_library_mode_fills_and_reads_a_page_and_leaves_nothing_running_or_on_disk(
    kernel_env: Path, web_fixture: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)
    monkeypatch.chdir(tmp_path)  # no project here, and nothing must be written here
    before = child_processes()
    with web.open(web_fixture.url) as page:
        assert len(child_processes()) > len(before)  # the private kernel is running
        page.locator("id=invoice-number").fill("INV-LIB-PY-1")
        page.locator("id=invoice-amount").fill("7.25")
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        page.locator("role=button[name='Submit Invoice']").click()
        status = page.locator("id=submission-status")
        status.wait_for(has_text="INV-LIB-PY-1")
        assert "INV-LIB-PY-1" in status.text_content()
        # An error that mentions the secret is masked by the kernel (Threat Model T1).
        with pytest.raises(LocatorTimeoutError) as raised:
            page.locator(f"role=button[name='{SECRET}']").click(timeout_ms=200)
        assert SECRET not in str(raised.value)
    assert wait_for_no_children(before) == []  # the kernel and its browser are gone
    assert list(tmp_path.iterdir()) == []  # library mode wrote nothing in the working folder
    submitted = [s for s in web_fixture.submissions() if s["invoiceNumber"] == "INV-LIB-PY-1"]
    assert len(submitted) == 1 and submitted[0]["apiSecret"] == SECRET and submitted[0]["amount"] == "7.25"


def test_async_library_mode(kernel_env: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)

    async def main() -> str:
        async with await web.open_async(web_fixture.url) as page:
            await page.locator("id=invoice-number").fill("INV-LIB-PY-ASYNC")
            await page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
            await page.locator("role=button[name='Submit Invoice']").click()
            status = page.locator("id=submission-status")
            await status.wait_for(has_text="INV-LIB-PY-ASYNC")
            return await status.text_content()

    assert "INV-LIB-PY-ASYNC" in asyncio.run(main())


def test_the_uipath_example_works_as_a_function_and_as_a_process(
    kernel_env: Path, web_fixture: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Invoke Python Method: load the file, call the function, get one JSON string back.
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)
    spec = importlib.util.spec_from_file_location("submit_invoice_example", EXAMPLE)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    called = json.loads(module.submit_invoice(web_fixture.url, "INV-UIPATH-FN", "10.00"))
    assert called["ok"] is True and "INV-UIPATH-FN" in called["confirmation"]

    # Invoke Process: one JSON line, exit 0, no secret in the output.
    env = {**os.environ, "PORTAL_API_SECRET": SECRET}
    ok = subprocess.run(
        [sys.executable, str(EXAMPLE), web_fixture.url, "INV-UIPATH-PROC", "11.00"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert ok.returncode == 0, ok.stderr
    line = json.loads(ok.stdout.strip())
    assert line["ok"] is True and "INV-UIPATH-PROC" in line["confirmation"]
    assert SECRET not in ok.stdout + ok.stderr

    # A failure is JSON too, with exit code 1, and the browser is still closed (the process exits).
    failed = subprocess.run(
        [sys.executable, str(EXAMPLE), f"{web_fixture.url}?variant=removed", "INV-X", "1"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert failed.returncode == 1 and json.loads(failed.stdout.strip())["ok"] is False
    assert SECRET not in failed.stdout + failed.stderr
    numbers = {s["invoiceNumber"] for s in web_fixture.submissions()}
    assert {"INV-UIPATH-FN", "INV-UIPATH-PROC"} <= numbers and "INV-X" not in numbers


@pytest.mark.skipif(sys.platform != "darwin", reason="the macOS fixture app runs on a Mac (local evidence)")
def test_library_mode_drives_the_macos_fixture_app(kernel_env: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from ottie import desktop

    repo = Path(__file__).resolve().parents[3]
    built = subprocess.run(
        [
            "node",
            "-e",
            "import('./fixtures/macos-app/build.mjs').then(m=>console.log(JSON.stringify(m.buildMacosFixtureApp())))",
        ],
        cwd=repo,
        capture_output=True,
        text=True,
        check=True,
    )
    fixture = json.loads(built.stdout.strip().splitlines()[-1])
    monkeypatch.setenv("PORTAL_API_SECRET", SECRET)
    release = desktop_lock("python/ottie/tests/test_library.py")
    try:
        assert app_pids(fixture["appName"]) == []  # never act on an instance this test did not launch
        with desktop.launch(fixture["bundleId"]) as app:
            app.locator("id=invoice-number").fill("INV-LIB-PY-MAC")
            app.locator("id=invoice-amount").fill("3.00")
            app.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
            app.locator("id=submit-invoice").click()
            status = app.locator("id=submission-status")
            status.wait_for(has_text="Submitted: INV-LIB-PY-MAC", timeout_ms=10_000)
            text = status.text_content()
            assert "INV-LIB-PY-MAC" in text and "secret-set" in text and SECRET not in text
        deadline = time.monotonic() + 5
        while app_pids(fixture["appName"]) and time.monotonic() < deadline:
            time.sleep(0.1)
        assert app_pids(fixture["appName"]) == []
    finally:
        release()


def app_pids(name: str) -> list[int]:
    out = subprocess.run(["pgrep", "-x", name], capture_output=True, text=True)
    return [int(p) for p in out.stdout.split()]


def desktop_lock(label: str, timeout_s: float = 600) -> Any:
    """The machine-wide desktop test lock, in the same format as fixtures/macos-app/lock.mjs (one desktop session)."""
    lock = Path(os.environ.get("OTTIE_DESKTOP_LOCK", Path.home() / ".ottie" / "desktop-tests.lock"))
    lock.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout_s
    while True:
        try:
            lock.mkdir()
            (lock / "owner.json").write_text(json.dumps({"pid": os.getpid(), "label": label, "since": time.ctime()}))
            break
        except FileExistsError:
            try:
                owner = json.loads((lock / "owner.json").read_text())
                os.kill(owner["pid"], 0)
            except (OSError, ValueError, KeyError):
                subprocess.run(["rm", "-rf", str(lock)], check=False)  # stale: its owner is gone
                continue
            if time.monotonic() > deadline:
                raise TimeoutError(f"the macOS desktop is in use by {owner.get('label')}") from None
            time.sleep(0.5)

    # A throwaway agent-desktop state for this run (the kernel inherits it), removed with the lock (#198).
    home = None
    if "AGENT_DESKTOP_HOME" not in os.environ:
        home = tempfile.mkdtemp(prefix="tw-agent-desktop-")
        os.environ["AGENT_DESKTOP_HOME"] = home

    def release() -> None:
        if home is not None:
            os.environ.pop("AGENT_DESKTOP_HOME", None)
            shutil.rmtree(home, ignore_errors=True)
        subprocess.run(["rm", "-rf", str(lock)], check=False)

    return release


def test_library_launch_passes_the_driver_id_to_the_kernel(kernel_env: Path) -> None:
    """``driver_id`` reaches the kernel (PH2-T11): an unknown id is refused by name, before anything starts."""
    from ottie import DriverUnavailableError, desktop

    with pytest.raises(DriverUnavailableError, match='no desktop driver "nope"'):
        desktop.launch("/apps/billing.jar", driver_id="nope", driver_options={"javaHome": "/jdk"})
