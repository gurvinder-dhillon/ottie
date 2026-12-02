import io
import json

import pytest
from taskwright_plugin import PROTOCOL_VERSION, Driver, PluginError, define_plugin, service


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


class DemoDriver(Driver):
    id = "demo-py-driver"
    capabilities = {
        "backgroundActions": True,
        "skeletonDrill": False,
        "nativeQueryPushdown": False,
        "screenshots": True,
    }

    def __init__(self) -> None:
        self.disposed = False

    def can_handle(self, target):
        return 100 if target.get("appName") == "Demo" else 0

    def list_targets(self):
        return [{"id": "t1", "kind": "custom", "appName": "Demo"}]

    def snapshot(self, target_id, opts=None):
        return {
            "snapshotId": "s1",
            "root": {
                "ref": "@py:0",
                "role": "window",
                "name": "Demo",
                "states": {"enabled": True, "visible": True, "focused": True},
                "hasChildren": False,
            },
        }

    def perform(self, target_id, ref, action):
        return {"ok": True, "value": f"{ref}:{action.get('kind')}"}

    def capture_screenshot(self, target_id, region=None):
        return b"\x89PNG"

    def dispose(self):
        self.disposed = True


def test_driver_plugin_handshake_rpc_and_dispose():
    drv = DemoDriver()
    drv_plugin = define_plugin("demo-py-driver", "0.1.0", driver=drv)

    responses = run(
        drv_plugin,
        request(0, "plugin/handshake", {"hostProtocolVersion": PROTOCOL_VERSION}),
        request(1, "driver/canHandle", {"target": {"id": "t1", "kind": "custom", "appName": "Demo"}}),
        request(2, "driver/listTargets", {}),
        request(3, "driver/snapshot", {"targetId": "t1"}),
        request(4, "driver/perform", {"targetId": "t1", "ref": "@py:0", "action": {"kind": "click"}}),
        request(5, "driver/captureScreenshot", {"targetId": "t1"}),
        request(6, "plugin/shutdown"),
    )

    manifest = responses[0]["result"]["manifest"]
    assert manifest["provides"]["driver"]["id"] == "demo-py-driver"
    assert manifest["provides"]["driver"]["capabilities"]["screenshots"] is True
    assert responses[1]["result"] == {"score": 100}
    assert responses[2]["result"]["targets"][0]["id"] == "t1"
    assert responses[3]["result"]["snapshotId"] == "s1"
    assert responses[4]["result"] == {"ok": True, "value": "@py:0:click"}
    assert responses[5]["result"]["mimeType"] == "image/png"
    assert responses[6]["result"] == {"ok": True}
    assert drv.disposed is True
