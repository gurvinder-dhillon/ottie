# SPDX-License-Identifier: Apache-2.0
"""Shared local HTTP fixture server helper for Python reference automation tests (PH1-T19)."""

from __future__ import annotations

import os
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Point the Python SDK at the workspace's built CLI kernel when not running from a bundled wheel.
_REPO_ROOT = Path(__file__).resolve().parents[3]
_WORKSPACE_KERNEL = _REPO_ROOT / "packages" / "cli" / "dist" / "bin.js"
if _WORKSPACE_KERNEL.exists():
    os.environ.setdefault("TASKWRIGHT_KERNEL", str(_WORKSPACE_KERNEL))

HandlerFn = Callable[[BaseHTTPRequestHandler], None]


@contextmanager
def local_portal(
    on_get: HandlerFn,
    on_post: HandlerFn | None = None,
) -> Iterator[str]:
    """Starts a local HTTP server on 127.0.0.1:0 in a background thread and closes it on exit."""

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            on_get(self)

        def do_POST(self) -> None:  # noqa: N802
            if on_post is not None:
                on_post(self)
            else:
                self.send_response(405)
                self.end_headers()

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def send_html(handler: BaseHTTPRequestHandler, html: str, status: int = 200) -> None:
    body = html.encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "text/html; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def send_text(
    handler: BaseHTTPRequestHandler,
    text: str,
    content_type: str = "text/plain; charset=utf-8",
    status: int = 200,
) -> None:
    body = text.encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)
