from unittest.mock import MagicMock, patch

from open_webui.utils import webhook
from open_webui.utils.telegram_markdown import Entity, cut, render, telegram_entities

TELEGRAM = "https://api.telegram.org/bot123:ABC/sendMessage?chat_id=5"


def shown(markdown):
    """The text, and each format with the words it covers."""
    text, entities = render(markdown)
    return text, [(e.type, text[e.start:e.end]) for e in entities]


def test_a_report_reads_without_its_markdown_marks():
    text, formats = shown(
        "✅ 运行 20261225-1 · 已完成\n\n线上版本是 `6b811730`。\n\n"
        "- **分页**：每页 10 条\n- **搜索**：已支持\n\n## 细节\n\n使用说明：\n- **列表**\n  - 入口：首页\n\n"
        "建议清单：\n- [x] 1. 标题：说明\n- [ ] 2. 另一个：说明"
    )
    assert text == (
        "✅ 运行 20261225-1 · 已完成\n\n线上版本是 6b811730。\n\n"
        "• 分页：每页 10 条\n• 搜索：已支持\n\n细节\n\n使用说明：\n• 列表\n    ◦ 入口：首页\n\n"
        "建议清单：\n☑ 1. 标题：说明\n☐ 2. 另一个：说明"
    )
    assert formats == [
        ("code", "6b811730"), ("bold", "分页"), ("bold", "搜索"), ("bold", "细节"), ("bold", "列表"),
    ]


def test_bold_closes_next_to_chinese_and_names_keep_their_underscores():
    assert shown("**验证：**通过，说明：**重点**。再看**“引号”**后面") == (
        "验证：通过，说明：重点。再看“引号”后面",
        [("bold", "验证："), ("bold", "重点"), ("bold", "“引号”")],
    )
    assert shown("HERMES_AGENT_TIMEOUT 和 2 * 3 * 4 与 a*b") == ("HERMES_AGENT_TIMEOUT 和 2 * 3 * 4 与 a*b", [])
    assert shown("`**原样**` ~~旧~~ *斜*") == (
        "**原样** 旧 斜", [("code", "**原样**"), ("strikethrough", "旧"), ("italic", "斜")])


def test_tables_code_quotes_links_and_numbers():
    assert shown("| 项 | 状态 | 备注 |\n|---|---|---|\n| `a` | **好** | |\n| b | 差 | 重试<br>两次 |") == (
        "a\n• 状态：好\n\nb\n• 状态：差\n• 备注：重试\n两次".replace("\n两次", "\n    两次"),
        [("code", "a"), ("bold", "a"), ("bold", "好"), ("bold", "b")],
    )
    text, entities = render("```python\nx = 1 < 2\n```\n> 引用\n> > 里层\n\n3. 三\n4. 四\n\n---")
    assert text == "x = 1 < 2\n引用\n里层\n\n3. 三\n4. 四\n\n—————"
    assert [(e.type, text[e.start:e.end], e.extra) for e in entities] == [
        ("pre", "x = 1 < 2", {"language": "python"}), ("blockquote", "引用\n里层", None)]
    # an address only the page can open is left as its words
    text, entities = render("[文档](https://x.y/a_b) [图](/api/v1/files/1) ![](https://x.y/p.png)")
    assert text == "文档 图 图片"
    assert [(e.type, e.extra) for e in entities] == [
        ("text_link", {"url": "https://x.y/a_b"}), ("text_link", {"url": "https://x.y/p.png"})]
    assert render("") == ("", [])


def test_offsets_are_utf16_and_a_cut_keeps_both_halves():
    text, entities = render("📈 **粗体**")
    assert telegram_entities(text, entities) == [{"type": "bold", "offset": 3, "length": 2}]
    whole = [Entity("bold", 2, 8)]
    assert cut(whole, 0, 5) == [Entity("bold", 2, 5)]
    assert cut(whole, 5, 10) == [Entity("bold", 0, 3)]
    assert cut(whole, 8, 10) == []


def _pushed(message, event, *responses):
    ok = MagicMock(status_code=200)
    with patch.object(webhook.requests, "post", side_effect=[*responses, *[ok] * 20]) as post:
        assert webhook.post_webhook("Halo", TELEGRAM, message, event) is True
    return [c.kwargs["json"] for c in post.call_args_list]


def test_a_push_formats_its_body_and_keeps_the_heading_as_written():
    event = {"title": "修 a*b*c_d", "url": "https://x/c/1", "message": "**好了**"}
    assert _pushed("修 a*b*c_d - https://x/c/1\n\n**好了**", event) == [{
        "chat_id": "5",
        "disable_web_page_preview": True,
        "text": "修 a*b*c_d - https://x/c/1\n\n好了",
        "entities": [
            {"type": "bold", "offset": 0, "length": 9},
            {"type": "bold", "offset": 27, "length": 2},
        ],
    }]


def test_an_approval_shows_its_command_as_written():
    message = "⏳ Hermes 请求执行命令\n标题 - https://x/c/1\n\n命令: rm -rf *.py `ls` __a__ *.js"
    [payload] = _pushed(message, {"title": "标题", "url": "https://x/c/1", "message": message})
    assert payload["text"] == message and "entities" not in payload


def test_refused_formats_are_dropped_not_the_message():
    event = {"title": "t", "url": "https://x/c/1", "message": "**好了**"}
    first, second = _pushed("t - https://x/c/1\n\n**好了**", event, MagicMock(status_code=400))
    assert "entities" in first and "entities" not in second
    assert second["text"] == first["text"] == "t - https://x/c/1\n\n好了"


def test_a_long_push_keeps_its_formats_and_link_in_every_part():
    body = "\n\n".join(f"- **第{i}项**：" + "字" * 900 for i in range(9))
    payloads = _pushed(f"t - https://x/c/1\n\n{body}", {"title": "t", "url": "https://x/c/1", "message": body})
    assert len(payloads) == 3
    bold = []
    for payload in payloads:
        units = payload["text"].encode("utf-16-le")
        bold += [units[e["offset"] * 2:(e["offset"] + e["length"]) * 2].decode("utf-16-le") for e in payload["entities"]]
    assert bold == ["t", *[f"第{i}项" for i in range(9)]]
    assert all(p["text"].endswith("\n\n🌐 https://x/c/1") for p in payloads[1:])


def test_a_push_with_more_formats_than_one_message_shows_goes_out_in_parts():
    body = "\n".join(f"- `c{i}`" for i in range(200))
    payloads = _pushed(f"t - https://x/c/1\n\n{body}", {"title": "t", "url": "https://x/c/1", "message": body})
    assert [len(p["entities"]) for p in payloads] == [90, 90, 21]
    assert sum(p["text"].count("• c") for p in payloads) == 200
    # formats piled on one word are no place to cut
    assert webhook.telegram_chunks("好" * 5, [Entity("bold", 0, 5)] * 300)[0][0] == "好" * 5
