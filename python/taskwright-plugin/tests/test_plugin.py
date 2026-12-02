import io
import json

import pytest
from taskwright_plugin import PROTOCOL_VERSION, PluginError, define_plugin, service


class Documents:
    def parse(self, path):
        return {"text": f"parsed {path}"}

    async def needs_ocr(self, path):
        return path.endswith(".png")

    def broken(self):
        raise PluginError("cannot parse this file")

    def _private(self):
        return "hidden"


def run(plugin, *messages):
    out = io.StringIO()
    plugin.serve(io.StringIO("".join(json.dumps(m) + "\n" for m in messages)), out)
    return [json.loads(line) for line in out.getvalue().splitlines()]


def request(i, method, params=None):
    return {"jsonrpc": "2.0", "id": i, "method": method, **({"params": params} if params is not None else {})}


@pytest.fixture
def plugin():
    return define_plugin(
        "acme-docs", "1.2.3", services=[service("documents", "1.0.0", Documents())], replaces=["documents"]
    )


def test_handshake_returns_manifest_with_public_methods_only(plugin):
    [response] = run(plugin, request(0, "plugin/handshake", {"hostProtocolVersion": PROTOCOL_VERSION}))
    manifest = response["result"]["manifest"]
    assert manifest["id"] == "acme-docs" and manifest["version"] == "1.2.3" and manifest["host"] == "stdio"
    assert manifest["provides"]["services"] == [
        {"name": "documents", "contractVersion": "1.0.0", "methods": ["broken", "needs_ocr", "parse"]}
    ]
    assert manifest["replaces"] == ["documents"]


def test_service_call_sync_and_async(plugin):
    responses = run(
        plugin,
        request(1, "service/call", {"service": "documents", "method": "parse", "args": ["a.pdf"]}),
        request(2, "service/call", {"service": "documents", "method": "needs_ocr", "args": ["scan.png"]}),
    )
    assert responses[0]["result"] == {"value": {"text": "parsed a.pdf"}}
    assert responses[1]["result"] == {"value": True}


def test_errors_are_reported_not_raised(plugin):
    responses = run(
        plugin,
        request(1, "service/call", {"service": "documents", "method": "broken", "args": []}),
        request(2, "service/call", {"service": "documents", "method": "_private", "args": []}),
        request(3, "service/call", {"service": "web", "method": "open", "args": []}),
        request(4, "no/such"),
    )
    assert responses[0]["error"]["message"] == "cannot parse this file"
    assert responses[1]["error"]["code"] == -32602
    assert responses[2]["error"]["code"] == -32602
    assert responses[3]["error"]["code"] == -32601


def test_shutdown_stops_serving(plugin):
    responses = run(
        plugin,
        request(1, "plugin/shutdown"),
        request(2, "service/call", {"service": "documents", "method": "parse", "args": ["x"]}),
    )
    assert responses == [{"jsonrpc": "2.0", "id": 1, "result": {"ok": True}}]


def test_invalid_definitions_are_rejected():
    with pytest.raises(ValueError):
        service("Documents", "1.0.0", Documents())
    with pytest.raises(ValueError):
        service("documents", "one", Documents())
    with pytest.raises(ValueError):
        service("documents", "1.0.0", {})
    with pytest.raises(ValueError):
        define_plugin("Acme", "1.0.0")
    with pytest.raises(ValueError):
        define_plugin("acme", "1.0.0", services=[service("documents", "1.0.0", Documents())] * 2)
