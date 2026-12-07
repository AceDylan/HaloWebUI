"""视频剧本流程 / 生图提示词增强: the stored setting and the executors it names."""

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
    assert vsf.normalize({"approval": "manual"})["approval"] == "auto"


def test_the_image_flow_has_a_writer_and_manual_or_user_approval():
    assert vsf.normalize(None, "image") == {"writer": "", "reviewer": "", "approval": "manual"}
    assert vsf.normalize({"writer": "runner:codex", "reviewer": "runner:agy", "approval": "user"}, "image") == {
        "writer": "runner:codex", "reviewer": "", "approval": "user"}
    assert vsf.normalize({"approval": "auto"}, "image")["approval"] == "manual"
    assert vsf.STUDIOS["image"]["key"] != vsf.STUDIOS["video"]["key"]


def test_current_reads_each_studio_from_its_own_key():
    class User:
        id = "u1"
        settings = {"video_script_flow": {"writer": "runner:officlaude", "approval": "user"},
                    "image_prompt_flow": {"writer": "hermes:gpt-chat", "approval": "user"}}

    import open_webui.models.users as users

    original = users.Users.get_user_by_id
    users.Users.get_user_by_id = staticmethod(lambda _id: None)
    try:
        assert vsf.current(User())["writer"] == "runner:officlaude"
        assert vsf.current(User(), "image") == {"writer": "hermes:gpt-chat", "reviewer": "", "approval": "user"}
    finally:
        users.Users.get_user_by_id = original


def test_actors_per_kind():
    assert vsf.actor(None, None, "", "writer") is None
    model = vsf.actor(None, None, "model:gpt-5", "writer")
    assert (model.name, model.timeout) == ("gpt-5", vsf.MODEL_TIMEOUT_SECONDS)
    runner = vsf.actor(None, None, "runner:codex", "reviewer")
    assert runner.name == "codex" and runner.timeout > vsf.RUNNER_TIMEOUT_SECONDS["video"]["reviewer"]
    image_runner = vsf.actor(None, None, "runner:codex", "writer", "image")
    assert vsf.RUNNER_TIMEOUT_SECONDS["image"]["writer"] < image_runner.timeout < runner.timeout
    hermes = vsf.actor(None, None, "hermes:gpt-chat", "writer")
    assert hermes.timeout > vsf.MODEL_TIMEOUT_SECONDS


def test_known_accepts_the_default_and_listed_refs_only():
    options = [{"ref": "runner:codex"}]
    assert vsf.known(options, "") and vsf.known(options, "runner:codex") and not vsf.known(options, "runner:agy")
