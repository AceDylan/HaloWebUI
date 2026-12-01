"""GET /manifest.json is answered by the backend (open_webui/static/manifest.json, else a
fallback in main.py), not by the front-end build's static/manifest.json. The installed app's
splash and title bar take their colours from it, so all three must say the same thing."""

import json
import re
from pathlib import Path

BACKEND_PKG = Path(__file__).resolve().parents[2]  # backend/open_webui
REPO_ROOT = BACKEND_PKG.parents[1]


def test_backend_manifest_matches_the_front_end_copy():
    frontend = json.loads((REPO_ROOT / "static" / "manifest.json").read_text("utf-8"))
    backend = json.loads((BACKEND_PKG / "static" / "manifest.json").read_text("utf-8"))
    assert backend == frontend


def test_main_py_fallback_uses_the_same_colours():
    frontend = json.loads((REPO_ROOT / "static" / "manifest.json").read_text("utf-8"))
    source = (BACKEND_PKG / "main.py").read_text("utf-8")
    fallback = {
        key: re.findall(rf'"{key}":\s*"([^"]+)"', source)
        for key in ("background_color", "theme_color")
    }
    assert fallback["background_color"] and fallback["theme_color"]
    assert set(fallback["background_color"]) == {frontend["background_color"]}
    assert set(fallback["theme_color"]) == {frontend["theme_color"]}
