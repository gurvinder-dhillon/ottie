from taskwright_plugin import PROTOCOL_VERSION


def test_protocol_version_matches_semver() -> None:
    parts = PROTOCOL_VERSION.split(".")
    assert len(parts) == 3
    assert all(p.isdigit() for p in parts)
