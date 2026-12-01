"""Shared pytest hooks for the backend tests."""

import os
import re
from pathlib import Path

_KNOWN_FAILURES = Path(__file__).with_name("known_failures.txt")


def _known_failures() -> set[str]:
    """``{"<file>::<test>"}`` from known_failures.txt (comments and blank lines skipped)."""
    if not _KNOWN_FAILURES.is_file():
        return set()
    entries = set()
    for line in _KNOWN_FAILURES.read_text(encoding="utf-8").splitlines():
        entry = re.split(r"\s+#", line.strip(), maxsplit=1)[0].strip()
        if entry and not entry.startswith("#"):
            entries.add(entry)
    return entries


def pytest_collection_modifyitems(config, items):
    """Deselect the tests listed in known_failures.txt (see its header)."""
    if os.environ.get("HALO_RUN_KNOWN_FAILURES") == "1":
        return
    known = _known_failures()
    if not known:
        return
    keep, drop = [], []
    for item in items:
        short = item.nodeid.rsplit("/", 1)[-1]
        (drop if short in known else keep).append(item)
    if drop:
        config.hook.pytest_deselected(items=drop)
        items[:] = keep
