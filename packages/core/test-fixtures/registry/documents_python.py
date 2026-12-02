"""A Python plugin that provides the existing "documents" service over stdio, replacing the TypeScript one."""

from taskwright_plugin import define_plugin, service


class Documents:
    def parse(self, path):
        return {"text": f"INVOICE ACME 120.50 ({path})", "pages": 1, "parser": "python"}


define_plugin(
    "python-documents",
    "1.0.0",
    services=[service("documents", "1.0.0", Documents())],
    replaces=["documents"],
).serve()
