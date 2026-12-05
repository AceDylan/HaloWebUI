"""视频剧本流程: the stored setting and the executors it names."""

import pathlib
import sys

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import video_script_flow as vsf  # noqa: E402


def test_refs_and_the_setting_are_normalized():
    assert vsf.parse_ref("runner:codex") == ("runner", "codex")
    assert vsf.parse_ref("hermes: gpt-chat ") == ("hermes", "gpt-chat")
    assert vsf.parse_ref("model:openai.gpt-5") == ("model", "openai.gpt-5")
    for bad in ("", None, "codex", "shell:rm", "runner:"):
        assert vsf.parse_ref(bad) == ("", "")
    assert vsf.normalize(None) == {"writer": "", "reviewer": "", "approval": "auto"}
    assert vsf.normalize({"writer": "runner:officlaude", "reviewer": "x:y", "approval": "user"}) == {
        "writer": "runner:officlaude", "reviewer": "", "approval": "user"}
    assert vsf.normalize({"approval": "maybe"})["approval"] == "auto"


def test_actors_per_kind():
    assert vsf.actor(None, None, "", "writer") is None
    model = vsf.actor(None, None, "model:gpt-5", "writer")
    assert (model.name, model.timeout) == ("gpt-5", vsf.MODEL_TIMEOUT_SECONDS)
    runner = vsf.actor(None, None, "runner:codex", "reviewer")
    assert runner.name == "codex" and runner.timeout > vsf.RUNNER_TIMEOUT_SECONDS["reviewer"]
    hermes = vsf.actor(None, None, "hermes:gpt-chat", "writer")
    assert hermes.timeout > vsf.MODEL_TIMEOUT_SECONDS


def test_known_accepts_the_default_and_listed_refs_only():
    options = [{"ref": "runner:codex"}]
    assert vsf.known(options, "") and vsf.known(options, "runner:codex") and not vsf.known(options, "runner:agy")
