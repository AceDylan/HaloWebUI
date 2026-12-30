"""run_question.py: a waiting run's question, read and answered from the page."""
import asyncio
import json

import pytest

import halowebui_teams.run_question as rq
from halowebui_teams.teams import TeamError

RUN = "20261230-101500-abcdef12"
REPORT = """做到一半。

QUESTION:
1. **旧配置**怎么处理？
   - A. 保留（推荐）：随时能退回
   - B. 清理：不能恢复

RESULT: 无
"""


class Adapter:
    def __init__(self, fail=False):
        self.events, self.said, self.fail, self._chat_type_map = [], [], fail, {}

    def build_source(self, **fields):
        from types import SimpleNamespace

        return SimpleNamespace(**fields)

    async def handle_message(self, event):
        if self.fail:
            raise RuntimeError("offline")
        self.events.append(event)

    async def send(self, chat_id, text, **_kw):
        self.said.append((chat_id, text))


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(rq, "_home", lambda: str(tmp_path))

    def make(**meta):
        folder = tmp_path / "reclaude-runs" / RUN
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "meta.json").write_text(json.dumps({
            "run_id": RUN, "status": "question", "session_id": "s-1", "origin_platform": "telegram",
            "origin_chat_id": "4242", "origin_session_id": "sess", **meta}))
        (folder / "result.md").write_text(REPORT)
        return folder

    return make


def answer(adapters, text="A"):
    return asyncio.run(rq.answer(RUN, text, adapters))


def test_reads_the_question_block_only(home):
    home()
    out = rq.read(RUN)
    assert out["runner"] == "reclaude" and out["platform"] == "telegram" and out["answered"] is False
    assert out["question"].startswith("QUESTION:") and "旧配置怎么处理" in out["question"]
    assert "做到一半" not in out["question"] and "RESULT" not in out["question"]


def test_answer_goes_in_as_a_reply_to_the_report_once(home):
    from gateway import runner_dispatch as rd

    folder = home()
    adapter = Adapter()
    text = "回答你的问题：\n1. 旧配置怎么处理？\n   → A. 保留"
    assert answer({"telegram": adapter}, text) == {"sent": True, "platform": "telegram"}
    event = adapter.events[0]
    assert event.text == text and event.source.user_id == event.source.chat_id == "4242"
    assert not event.internal  # the usual sender check still applies
    assert rd._REPORT_HEADLINE_RE.match(event.reply_to_text).group(2) == RUN
    assert "A. 保留" in adapter.said[0][1]
    assert rq.read(RUN)["answered"] is True
    with pytest.raises(TeamError) as err:
        answer({"telegram": adapter})
    assert err.value.status == 409 and len(adapter.events) == 1
    assert (folder / "button-report.claimed").exists()  # the report's own buttons know too


def test_a_failed_send_can_be_tried_again(home):
    folder = home()
    with pytest.raises(RuntimeError):
        answer({"telegram": Adapter(fail=True)})
    with pytest.raises(TeamError):
        answer({})  # the channel is not connected
    assert not (folder / "button-report.claimed").exists()
    assert answer({"telegram": Adapter()})["sent"]


@pytest.mark.parametrize("meta", [
    {"origin_platform": "api_server"}, {"origin_chat_id": "-100123"}, {"status": "ok"}, {"session_id": ""}])
def test_refuses_what_is_not_waiting_in_a_direct_chat(home, meta):
    home(**meta)
    adapter = Adapter()
    with pytest.raises(TeamError) as err:
        answer({"telegram": adapter})
    assert err.value.status == 409 and not adapter.events


@pytest.mark.parametrize("text", ["", "/stop"])
def test_only_words_go_in(home, text):
    home()
    with pytest.raises(TeamError) as err:
        answer({"telegram": Adapter()}, text)
    assert err.value.status == 400


def test_unknown_run(home):
    with pytest.raises(TeamError) as err:
        rq.read("../../etc/passwd")
    assert err.value.status == 400
    with pytest.raises(TeamError) as err:
        rq.read(RUN)
    assert err.value.status == 404
