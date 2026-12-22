"""额度受限的提醒: one message per account, choices by button (Telegram) and by reply (QQ), one state."""

import asyncio
import time
from types import SimpleNamespace

import pytest

from halowebui_teams import quota_holds, quota_notice
from test_quota_holds import _plan, team  # noqa: F401 — the fixture
from test_remote import QQ_USER, _dispatch, _event, remote  # noqa: F401 — the fixture
from test_tg import OWNER, TG_USER, linked  # noqa: F401 — the fixture
from tg_html import assert_telegram_html


@pytest.fixture(autouse=True)
def clean(monkeypatch, tmp_path):
    monkeypatch.setenv("HALO_TEAMS_QUOTA_STORE", str(tmp_path / "quota-notices.json"))
    monkeypatch.setattr(quota_notice, "_failed", {})
    monkeypatch.setattr(quota_notice, "SETTLE", 0)
    monkeypatch.setattr(quota_notice, "_shown", {})
    synced = []
    monkeypatch.setattr(quota_notice.link, "configured", lambda: True)
    monkeypatch.setattr(quota_notice.link, "sync", lambda owner, team_id: synced.append((owner, team_id)))
    return synced


@pytest.fixture
def told(linked, monkeypatch):  # noqa: F811
    """What the chat shows now: every message by id, edits included."""
    shown = {}

    def send(chat_id, text, buttons=None, **_kw):
        mid = 100 + len(shown)
        shown[mid] = SimpleNamespace(text=text, buttons=buttons or [], edits=0)
        return mid

    def edit(_chat, mid, text, buttons=None):
        assert_telegram_html(text)
        shown[mid].text, shown[mid].buttons, shown[mid].edits = text, buttons or [], shown[mid].edits + 1
        return "ok"

    async def aedit(*args):
        return edit(*args)

    monkeypatch.setattr(linked.telegram, "send", send)
    monkeypatch.setattr(linked.telegram, "edit", edit)
    monkeypatch.setattr(linked.telegram, "aedit", aedit)
    return shown


def _press(linked, told, data, *, message_id=100, user=TG_USER):  # noqa: F811
    answers = []

    class Query:
        from_user = SimpleNamespace(id=user, first_name="Ace")
        message = SimpleNamespace(chat_id=TG_USER, message_id=message_id)

        async def answer(self, text="", show_alert=False):
            answers.append(text)

    query = Query()
    query.data = "ht:" + data
    asyncio.run(linked.telegram._handle_callback(query))
    return answers


def _specs(message):
    return [spec for row in message.buttons for _label, spec in row]


def _limited(t, *indexes):
    t.tick()
    codex = [c for c in t.fake.calls if c[0].endswith("codex-run.sh")]
    for argv in codex:
        t.limit(argv[argv.index("--run-id") + 1])
    t.tick()


def test_a_paused_task_is_told_once_with_every_choice(pkg, team, linked, told):  # noqa: F811
    t = team()
    _limited(t)
    for _ in range(3):
        quota_notice.tick([t.slug])
    assert len(told) == 1
    message = told[100]
    assert_telegram_html(message.text)
    for part in ("额度受限，等你决定", "T1 任务 T1", "已用完", "预计恢复：北京时间", "已有改动都保留"):
        assert part in message.text, part
    gid = next(iter(quota_notice.entries()))
    assert [s for s in _specs(message) if s.startswith("cb:")] == [f"cb:{a}:{gid}" for a in ("qw", "qr", "qs", "qk", "qe")]
    assert all(len(("ht:" + s[3:]).encode()) <= 64 for s in _specs(message) if s.startswith("cb:"))


def test_wait_by_button_and_the_message_follows_the_page(pkg, team, linked, told):  # noqa: F811
    t = team()
    _limited(t)
    quota_notice.tick([t.slug])
    gid = next(iter(quota_notice.entries()))
    said = _press(linked, told, f"qw:{gid}")
    assert "自动继续" in said[0] and t.hold()["state"] == "waiting" and t.hold()["decided_via"] == "telegram"
    assert "自动继续" in told[100].text and f"cb:qw:{gid}" not in _specs(told[100]) and f"cb:qr:{gid}" in _specs(told[100])
    t.decide("keep", via="web")  # changed on the page
    quota_notice.tick([t.slug])
    assert "保持暂停" in told[100].text
    t.decide("retry", via="web")
    quota_notice.tick([])
    assert "已处理" in told[100].text and "立即重试" in told[100].text and not told[100].buttons
    said = _press(linked, told, f"qr:{gid}")
    assert "立即重试" in said[0]
    t.tick()
    t.tick()
    assert len(t.fake.calls) == 2 and len(told) == 1  # nothing started twice


def test_another_runner_by_button(pkg, team, linked, told, availability):  # noqa: F811
    t = team()
    _limited(t)
    quota_notice.tick([t.slug])
    gid = next(iter(quota_notice.entries()))
    _press(linked, told, f"qs:{gid}")
    assert "换谁接手" in told[100].text and f"cb:qp:{gid}:officlaude" in _specs(told[100])
    assert not any(s.endswith(":codex") for s in _specs(told[100]))
    _press(linked, told, f"qp:{gid}:officlaude")
    assert f"cb:qx:{gid}:officlaude:t" in _specs(told[100]) and f"cb:qx:{gid}:officlaude:r" in _specs(told[100])
    said = _press(linked, told, f"qx:{gid}:officlaude:t")
    assert "officlaude" in said[0] and t.read()["tasks"][t.tasks["T1"]]["executor"] == "officlaude"


def test_ending_asks_once_more(pkg, team, linked, told):  # noqa: F811
    t = team()
    _limited(t)
    quota_notice.tick([t.slug])
    gid = next(iter(quota_notice.entries()))
    _press(linked, told, f"qe:{gid}")
    assert t.hold() and "确认终止" in str(told[100].buttons)
    _press(linked, told, f"qy:{gid}")
    assert t.hold() is None and t.snap()["sub_status"] == "stopped"


def test_one_account_is_one_message_across_teams_and_one_choice(pkg, team, linked, told):  # noqa: F811
    first, second = team(), team(_plan(("T1", "dev", []), ("T2", "dev", [])))
    _limited(first)
    second.fake.calls.clear()
    _limited(second)
    quota_notice.tick([first.slug, second.slug])
    assert len(told) == 1 and "个任务等你决定" in told[100].text
    gid = next(iter(quota_notice.entries()))
    held = len(quota_notice.entries()[gid]["holds"])
    said = _press(linked, told, f"qw:{gid}")
    assert f"{held} 个任务" in said[0] and held >= 2
    assert first.hold()["state"] == second.hold()["state"] == "waiting"


def test_a_task_that_joins_later_changes_the_message_instead_of_sending_another(pkg, team, linked, told, availability):  # noqa: F811
    first = team()
    _limited(first)
    quota_notice.tick([first.slug])
    availability.quota["codex"] = "Codex 5 小时额度已用完"
    second = team()
    second.tick()
    quota_notice.tick([first.slug, second.slug])
    assert len(told) == 1 and told[100].edits == 1 and "2 个任务" in told[100].text


def test_split_gives_every_task_its_own_choice(pkg, team, linked, told, availability):  # noqa: F811
    availability.quota["codex"] = "Codex 每周额度已用完"
    t = team(_plan(("T1", "dev", []), ("T2", "dev", [])))
    t.tick()
    quota_notice.tick([t.slug])
    gid = next(iter(quota_notice.entries()))
    _press(linked, told, f"qo:{gid}")
    assert len(told) == 3 and "拆开" in told[100].text
    quota_notice.tick([t.slug])
    assert len(told) == 3  # and they are not merged again
    mine = next(g for g, e in quota_notice.entries().items() if not e.get("closed") and "T2" in e["holds"][0]["name"])
    _press(linked, told, f"qx:{mine}:officlaude:t", message_id=102)
    assert t.hold("T1") and t.hold("T2") is None


def test_nothing_is_sent_while_the_page_is_open_but_it_is_later(pkg, team, linked, told):  # noqa: F811
    t = team()
    _limited(t)
    linked.notify.mark_seen(t.team_id)
    quota_notice.tick([t.slug])
    assert not told
    linked.notify._seen.clear()
    quota_notice.tick([t.slug])
    assert len(told) == 1


def test_a_stranger_cannot_decide(pkg, team, linked, told):  # noqa: F811
    t = team()
    _limited(t)
    quota_notice.tick([t.slug])
    gid = next(iter(quota_notice.entries()))
    assert "主人" in _press(linked, told, f"qr:{gid}", user="999")[0]
    assert t.hold()["state"] == "ask"


@pytest.mark.parametrize("text, expected", [
    ("等待", ("wait", "", "task", None, None)), ("等待#1002", ("wait", "", "task", 1002, None)),
    ("1", ("wait", "", "task", None, None)), ("#1002 重试", ("retry", "", "task", 1002, None)),
    ("换 officlaude", ("switch", "officlaude", "task", None, None)), ("换人", ("switch", "", "task", None, None)),
    ("换 officlaude 本轮#1002-2", ("switch", "officlaude", "round", 1002, 2)), ("3 agy", ("switch", "agy", "task", None, None)),
    ("保持暂停。", ("keep", "", "task", None, None)), ("终止", ("terminate", "", "task", None, None)),
    ("等待是什么意思", None), ("换个话题", None), ("12", None), ("重试一下登录", None),
])
def test_qq_words(text, expected):
    got = quota_notice.parse_reply(text)
    assert (got and (got["action"], got["runner"], got["scope"], got["n"], got["item"])) == expected


def test_qq_gets_a_numbered_message_and_answers_by_text(pkg, team, remote, monkeypatch):  # noqa: F811
    origin = {"platform": "qqbot", "chat_id": QQ_USER, "user_id": QQ_USER}
    t = team(origin=origin)
    _limited(t)
    quota_notice.tick([t.slug])
    quota_notice.tick([t.slug])
    assert len(remote.sent) == 1 and "【#" in remote.sent[0]["text"] and "<" not in remote.sent[0]["text"]
    n = next(iter(quota_notice.entries().values()))["n"]
    assert f"等待#{n}" in remote.sent[0]["text"]
    # a sentence that only starts like a choice goes on to Hermes
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "等待是什么意思")) is None
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "换人"))["action"] == "skip"
    assert "officlaude" in remote.sent[-1]["text"] and t.hold()["state"] == "ask"
    _dispatch(remote.remote, _event("qqbot", QQ_USER, f"等待#{n}"))
    assert t.hold()["state"] == "waiting" and t.hold()["decided_via"] == "qq" and remote.sent[-1]["text"].startswith("✅")
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "换 officlaude"))
    assert t.hold() is None and t.read()["tasks"][t.tasks["T1"]]["executor"] == "officlaude"
    # settled: the words are ordinary messages again
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "等待")) is None


def test_a_bare_number_counts_only_soon_after_the_message(pkg, team, remote):  # noqa: F811
    t = team(origin={"platform": "qqbot", "chat_id": QQ_USER, "user_id": QQ_USER})
    _limited(t)
    quota_notice.tick([t.slug])
    gid = next(iter(quota_notice.entries()))
    quota_notice._put(gid, sent_at=time.time() - 3600)
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "1")) is None and t.hold()["state"] == "ask"
    quota_notice._put(gid, sent_at=time.time())
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "1"))
    assert t.hold()["state"] == "waiting" and quota_holds.held(t.read(), t.tasks["T1"])["decided_via"] == "qq"


def test_the_page_is_told_when_a_pause_changes(pkg, team, linked, told, clean):  # noqa: F811
    t = team()
    _limited(t)

    def tick(slugs):
        quota_notice.tick(slugs)
        time.sleep(0.05)
        return len(clean)

    assert tick([t.slug]) == 1 and tick([t.slug]) == 1
    t.decide("wait")
    assert tick([t.slug]) == 2
    t.decide("retry")
    assert tick([]) == 3 and tick([]) == 3 and clean[-1] == ("u1", t.team_id)
