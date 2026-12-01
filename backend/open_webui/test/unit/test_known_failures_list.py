"""known_failures.txt stays a list of real, existing tests with a reason each."""

import re
from pathlib import Path

LIST = Path(__file__).resolve().parents[1] / "known_failures.txt"


def test_every_entry_names_an_existing_test_and_says_why():
    for line in LIST.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        entry, _, reason = line.partition("#")
        file_name, _, test_name = entry.strip().partition("::")
        assert reason.strip(), f"no reason given for {entry}"
        source = (Path(__file__).parent / file_name).read_text(encoding="utf-8")
        assert re.search(rf"def {re.escape(test_name)}\(", source), f"{entry} does not exist"
