"""Builds the two candidate `taskwright` wheels for G-S03, using only the Python standard library.

Option A ("bundled"):  one wheel per platform with the kernel executable inside the package.
Option B ("download"): one pure-Python wheel; `taskwright install` downloads the pinned kernel for the
                       current platform, verifies its SHA-256 and caches it per version.

Both share the same client (`taskwright.hello()`), which starts the kernel and speaks JSON-RPC over stdio.
Kernel lookup order: TASKWRIGHT_KERNEL (air-gapped installs) -> bundled kernel -> downloaded kernel.

Usage (after scripts/build.mjs):
    python3 -I scripts/build_wheels.py --base-url https://example.invalid/kernel
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION = "0.0.0"
PLATFORM_TAGS = {
    "darwin-arm64": "macosx_11_0_arm64",
    "linux-x64": "manylinux_2_28_x86_64",
    "win-x64": "win_amd64",
}

CLIENT = '''"""Taskwright client (G-S03 spike): starts the kernel and calls it over JSON-RPC on stdio."""

from __future__ import annotations

import json
import subprocess

from ._locate import KernelNotInstalled, kernel_path

__all__ = ["KernelNotInstalled", "hello", "kernel_path"]
__version__ = "{version}"


def hello(name: str = "python") -> dict:
    requests = [
        {{"jsonrpc": "2.0", "id": 1, "method": "hello", "params": {{"name": name}}}},
        {{"jsonrpc": "2.0", "id": 2, "method": "shutdown"}},
    ]
    proc = subprocess.run(
        [str(kernel_path())],
        input="".join(json.dumps(r) + "\\n" for r in requests),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"kernel exited with {{proc.returncode}}: {{proc.stderr.strip()[:500]}}")
    first = json.loads(proc.stdout.splitlines()[0])
    if "error" in first:
        raise RuntimeError(first["error"]["message"])
    return first["result"]
'''

LOCATE = '''"""Finds the kernel executable: TASKWRIGHT_KERNEL, then the bundled copy, then the downloaded copy."""

from __future__ import annotations

import os
import platform
import sys
from pathlib import Path

VERSION = "{version}"


class KernelNotInstalled(RuntimeError):
    pass


def platform_key() -> str:
    machine = platform.machine().lower()
    arch = {{"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "amd64": "x64"}}.get(machine, machine)
    system = {{"darwin": "darwin", "linux": "linux", "win32": "win"}}.get(sys.platform, sys.platform)
    return f"{{system}}-{{arch}}"


def executable_name() -> str:
    return "taskwright-kernel.exe" if sys.platform == "win32" else "taskwright-kernel"


def cache_dir() -> Path:
    if os.environ.get("TASKWRIGHT_CACHE"):
        base = Path(os.environ["TASKWRIGHT_CACHE"])
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches" / "taskwright"
    elif sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "taskwright"
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "taskwright"
    return base / VERSION / platform_key()


def kernel_path() -> Path:
    override = os.environ.get("TASKWRIGHT_KERNEL")
    if override:
        path = Path(override)
        if not path.is_file():
            raise KernelNotInstalled(f"TASKWRIGHT_KERNEL points to a missing file: {{path}}")
        return path
    bundled = Path(__file__).with_name("_kernel") / executable_name()
    if bundled.is_file():
        return bundled
    downloaded = cache_dir() / executable_name()
    if downloaded.is_file():
        return downloaded
    raise KernelNotInstalled(
        "The Taskwright kernel is not installed. Run `taskwright install`, or set TASKWRIGHT_KERNEL "
        "to the path of a kernel executable (offline / air-gapped machines)."
    )
'''

INSTALL = '''"""`taskwright install`: downloads the pinned kernel for this platform, verifies it and caches it."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

from ._locate import cache_dir, executable_name, platform_key

MANIFEST = json.loads(Path(__file__).with_name("_manifest.json").read_text())


class KernelDownloadError(RuntimeError):
    pass


def install() -> Path:
    key = platform_key()
    entry = MANIFEST.get(key)
    if entry is None:
        raise KernelDownloadError(f"no kernel published for platform {{key}}")
    target = cache_dir() / executable_name()
    if target.is_file() and _sha256(target) == entry["sha256"]:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with urllib.request.urlopen(entry["url"], timeout=60) as response:
            data = response.read()
    except (urllib.error.URLError, OSError) as error:
        raise KernelDownloadError(
            f"could not download the kernel from {{entry['url']}} ({{error}}). On an offline or air-gapped "
            "machine, copy the kernel executable over and set TASKWRIGHT_KERNEL to its path."
        ) from None
    digest = hashlib.sha256(data).hexdigest()
    if digest != entry["sha256"]:
        raise KernelDownloadError(f"checksum mismatch for {{entry['url']}}: got {{digest}}, expected {{entry['sha256']}}")
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".download-")
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)
    os.chmod(tmp, 0o755)
    os.replace(tmp, target)
    return target


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()
'''

MAIN = '''"""Command line: `taskwright install` (option B only) and `taskwright hello`."""

from __future__ import annotations

import json
import sys


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    command = args[0] if args else "hello"
    if command == "install":
        try:
            from ._install import KernelDownloadError, install
        except ImportError:
            print("this build bundles the kernel; nothing to install", file=sys.stderr)
            return 0
        try:
            print(install())
        except KernelDownloadError as error:
            print(f"error: {{error}}", file=sys.stderr)
            return 1
        return 0
    if command == "hello":
        from . import KernelNotInstalled, hello

        try:
            print(json.dumps(hello()))
        except KernelNotInstalled as error:
            print(f"error: {{error}}", file=sys.stderr)
            return 1
        return 0
    print(f"unknown command: {{command}}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
'''


def _record_line(name: str, data: bytes) -> str:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
    return f"{name},sha256={digest},{len(data)}"


def _write_wheel(path: Path, files: dict[str, tuple[bytes, int]], tag: str, purelib: bool) -> Path:
    dist_info = f"taskwright-{VERSION}.dist-info"
    files = dict(files)
    files[f"{dist_info}/METADATA"] = (
        f"Metadata-Version: 2.1\nName: taskwright\nVersion: {VERSION}\nSummary: G-S03 spike build\n"
        "License: Apache-2.0\nRequires-Python: >=3.10\n".encode(),
        0o644,
    )
    files[f"{dist_info}/WHEEL"] = (
        f"Wheel-Version: 1.0\nGenerator: taskwright-spike\nRoot-Is-Purelib: {'true' if purelib else 'false'}\n"
        f"Tag: {tag}\n".encode(),
        0o644,
    )
    files[f"{dist_info}/entry_points.txt"] = (b"[console_scripts]\ntaskwright = taskwright.__main__:main\n", 0o644)
    record = [_record_line(name, data) for name, (data, _) in files.items()]
    record.append(f"{dist_info}/RECORD,,")
    files[f"{dist_info}/RECORD"] = ("\n".join(record).encode() + b"\n", 0o644)

    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as wheel:
        for name, (data, mode) in files.items():
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = (0o100000 | mode) << 16  # keeps the executable bit through pip
            info.compress_type = zipfile.ZIP_DEFLATED
            wheel.writestr(info, data, compresslevel=9)
    return path


def _client_files(include_installer: bool, manifest: dict | None = None) -> dict[str, tuple[bytes, int]]:
    files = {
        "taskwright/__init__.py": (CLIENT.format(version=VERSION).encode(), 0o644),
        "taskwright/_locate.py": (LOCATE.format(version=VERSION).encode(), 0o644),
        "taskwright/__main__.py": (MAIN.format().encode(), 0o644),
    }
    if include_installer:
        files["taskwright/_install.py"] = (INSTALL.format().encode(), 0o644)
        files["taskwright/_manifest.json"] = (json.dumps(manifest, indent=2).encode(), 0o644)
    return files


def build_bundled(executable: Path, target: str, out_dir: Path) -> Path:
    """Option A: platform wheel with the kernel inside."""
    name = "taskwright-kernel.exe" if target.startswith("win") else "taskwright-kernel"
    files = _client_files(include_installer=False)
    files[f"taskwright/_kernel/{name}"] = (executable.read_bytes(), 0o755)
    tag = f"py3-none-{PLATFORM_TAGS[target]}"
    return _write_wheel(out_dir / f"taskwright-{VERSION}-{tag}.whl", files, tag, purelib=False)


def build_download(executables: dict[str, Path], base_url: str, out_dir: Path) -> Path:
    """Option B: pure wheel plus a manifest of pinned kernel URLs and SHA-256 digests."""
    manifest = {
        target: {"url": f"{base_url.rstrip('/')}/{exe.name}", "sha256": hashlib.sha256(exe.read_bytes()).hexdigest()}
        for target, exe in executables.items()
    }
    files = _client_files(include_installer=True, manifest=manifest)
    return _write_wheel(out_dir / f"taskwright-{VERSION}-py3-none-any.whl", files, "py3-none-any", purelib=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base-url", default="https://example.invalid/kernel", help="where option B downloads from")
    parser.add_argument("--targets", default=",".join(PLATFORM_TAGS), help="comma-separated targets to build wheels for")
    args = parser.parse_args()
    targets = args.targets.split(",")
    exe_dir = ROOT / "dist" / "exe"
    report = {"version": VERSION, "wheels": []}
    for runtime in ("node", "bun"):
        for target in targets:
            exe = exe_dir / f"{runtime}-{target}{'.exe' if target.startswith('win') else ''}"
            wheel = build_bundled(exe, target, ROOT / "dist" / "wheels" / runtime)
            size = round(wheel.stat().st_size / 1e6, 1)
            report["wheels"].append({"option": "A", "runtime": runtime, "target": target, "file": wheel.name, "sizeMB": size})
            print(f"A {runtime:4} {target:13} {size:6} MB  {wheel.name}")
    node_exes = {t: exe_dir / f"node-{t}{'.exe' if t.startswith('win') else ''}" for t in targets}
    wheel = build_download(node_exes, args.base_url, ROOT / "dist" / "wheels" / "download")
    size = round(wheel.stat().st_size / 1e3, 1)
    report["wheels"].append({"option": "B", "runtime": "node (downloaded)", "target": "any", "file": wheel.name, "sizeKB": size})
    print(f"B any               {size} KB  {wheel.name}")
    (ROOT / "results").mkdir(exist_ok=True)
    (ROOT / "results" / f"wheels-{sys.platform}.json").write_text(json.dumps(report, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
