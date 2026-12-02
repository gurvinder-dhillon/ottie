# taskwright-plugin

A helper for writing Taskwright plugins in Python. It uses the standard library only. The plugin runs as its own process, and the kernel talks to it over JSON-RPC on stdio (ADR-003, ADR-006). The helper handles `plugin/handshake`, `plugin/shutdown` and `service/call`. Its logs go to stderr, so stdout carries only protocol messages.

```python
from taskwright_plugin import define_plugin, service


class Documents:
    def parse(self, path):
        return {"text": f"INVOICE ACME 120.50 ({path})"}


define_plugin(
    "python-documents",
    "1.0.0",
    services=[service("documents", "1.0.0", Documents())],
    replaces=["documents"],  # take over the existing provider, on purpose
).serve()
```

Service methods may be plain or `async`. To raise a protocol error with a message, raise `PluginError`.

Licence: Apache-2.0.
