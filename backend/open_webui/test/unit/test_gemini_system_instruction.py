import pathlib
import sys


_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import gemini as gemini_router



merge = gemini_router.merge_system_instruction


def test_several_system_messages_are_all_kept_in_order():
    rag = "Respond using the context.\n<source id=\"1\">城市 销量 青岛 4271</source>"
    rules = "[HALOWEBUI_HTML_VISUAL_ARTIFACT_MODE] 回答规则"
    merged = None
    for content in (rag, rules):
        merged = merge(merged, content)
    assert merged == f"{rag}\n\n{rules}"


def test_single_system_message_is_unchanged():
    assert merge(None, "只有一条") == "只有一条"


def test_empty_system_messages_are_skipped():
    assert merge(None, "") is None
    assert merge("规则", "   ") == "规则"
    assert merge("规则", None) == "规则"


def test_list_content_keeps_its_text_parts():
    content = [{"type": "text", "text": "甲"}, {"type": "image_url", "image_url": {"url": "x"}}, {"type": "text", "text": "乙"}]
    assert merge("前", content) == "前\n\n甲\n乙"
