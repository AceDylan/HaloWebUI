"""通话录音带: the lines of a call become three short lists, each entry pointing at its line."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from open_webui.utils.call_notes import TRANSCRIPT_TOKENS, call_notes_messages, call_rows, parse_call_notes
from open_webui.utils.chat_handoff import estimate_tokens


def test_rows_are_numbered_by_their_place_and_lose_the_oldest_first():
    lines = [
        {"role": "user", "text": "周五之前把\n发票发给老王"},
        {"role": "assistant", "text": "  "},
        {"role": "assistant", "text": "好，周五前"},
    ]
    assert call_rows(lines) == ["[1] 我：周五之前把 发票发给老王", "[3] 助手：好，周五前"]

    long = [{"role": "user", "text": f"{i}" + "字" * 1100} for i in range(40)]
    rows = call_rows(long)
    assert rows[-1].startswith("[40] ") and 15 < len(rows) < 40
    assert estimate_tokens("\n".join(rows)) <= TRANSCRIPT_TOKENS
    assert call_notes_messages(rows)[0]["content"].endswith(rows[-1])


def test_an_answer_is_read_strictly_but_a_wrong_line_only_loses_its_link():
    answer = """```json
    {"agreed": [{"text": "周五 前交", "line": 2}, {"text": "周五 前交", "line": 3}],
     "todo": [{"text": "给老王发发票", "line": 9}, "订会议室", {"text": ""}, {"line": 1}],
     "open": "没有"}
    ```"""
    assert parse_call_notes(answer, 3) == {
        "agreed": [{"text": "周五 前交", "line": 2}],
        "todo": [{"text": "给老王发发票", "line": None}, {"text": "订会议室", "line": None}],
        "open": [],
    }
    assert parse_call_notes("整理好了", 3) is None
    assert parse_call_notes('{"ok": true}', 3) is None


def _request(external=""):
    config = SimpleNamespace(TASK_MODEL=None, TASK_MODEL_EXTERNAL=external)
    return SimpleNamespace(state=SimpleNamespace(), app=SimpleNamespace(state=SimpleNamespace(config=config)))


def test_endpoint_asks_the_background_text_model_once(monkeypatch):
    from open_webui.routers import tasks

    seen = []

    async def fake_models(request, user):
        return {"gpt-mini": {"id": "gpt-mini", "owned_by": "openai"}, "hermes-agent": {"id": "hermes-agent"}}

    async def fake_completion(request, form_data, user):
        seen.append(form_data)
        content = '{"agreed": [], "todo": [{"text": "发发票", "line": 1}], "open": []}'
        return {"choices": [{"message": {"role": "assistant", "content": content}}]}

    monkeypatch.setattr(tasks, "_get_request_models", fake_models)
    monkeypatch.setattr(tasks, "generate_chat_completion", fake_completion)
    form = tasks.CallNotesForm(model="hermes-agent", lines=[{"role": "user", "text": "周五把发票发了"}])
    user = SimpleNamespace(id="u1")

    notes = asyncio.run(tasks.create_call_notes(_request("gpt-mini"), form, user=user))
    assert notes["todo"] == [{"text": "发发票", "line": 1}]
    assert [payload["model"] for payload in seen] == ["gpt-mini"]

    # an agent run is no note taker
    with pytest.raises(HTTPException) as refused:
        asyncio.run(tasks.create_call_notes(_request(), form, user=user))
    assert refused.value.status_code == 400 and len(seen) == 1
