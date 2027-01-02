import json

from open_webui.utils import orbit_city


def _write(tmp_path, monkeypatch, text):
    monkeypatch.setattr(orbit_city, "DATA_DIR", tmp_path)
    if text is not None:
        (tmp_path / orbit_city.FILE).write_text(text, encoding="utf-8")


def test_nothing_was_counted_yet(tmp_path, monkeypatch):
    _write(tmp_path, monkeypatch, None)
    assert orbit_city.read() is None


def test_only_known_houses_and_plain_numbers_pass(tmp_path, monkeypatch):
    rows = {
        "tower": [117, 40, 1798000000, 30, 2],
        "lab": [3, 1],
        "power": [True, -4, "x", 2.5, 1, 99],
        "secret": [1, 1, 1, 1, 1],
        "radar": "3",
    }
    _write(tmp_path, monkeypatch, json.dumps(rows))
    assert orbit_city.read() == {
        "tower": [117, 40, 1798000000, 30, 2],
        "lab": [3, 1, 0, 0, 0],
        "power": [0, 0, 0, 0, 1],
    }


def test_a_damaged_file_is_as_good_as_none(tmp_path, monkeypatch):
    _write(tmp_path, monkeypatch, "{oops")
    assert orbit_city.read() is None
    _write(tmp_path, monkeypatch, "[1, 2]")
    assert orbit_city.read() is None
