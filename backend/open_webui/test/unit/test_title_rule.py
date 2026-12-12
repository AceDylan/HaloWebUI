"""Titles are Chinese and at most 10 字 (utils/task.py): a Chinese character is one 字, an
English word or a number one; the leading emoji, spaces and punctuation are not counted."""

import pathlib
import sys

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils.task import (  # noqa: E402
    TITLE_MAX_UNITS,
    normalize_generated_title,
    parse_generated_title,
    title_units,
    truncate_title,
)


def _res(content):
    return {"choices": [{"message": {"content": content}}]}


def test_units_count_chinese_characters_and_english_words():
    assert TITLE_MAX_UNITS == 10
    assert title_units("🚀 HaloWebUI 发布流程") == 5
    assert title_units("🔧 Gemini 请求头修复") == 6
    assert title_units("GPT-5.2 与 Claude 4 对比") == 6
    assert title_units("📉 ，。") == 0


def test_long_titles_are_cut_after_the_tenth_unit_without_a_dangling_joiner():
    assert truncate_title("🔌 Hermes 网关端口冲突导致无法启动的排查") == "🔌 Hermes 网关端口冲突导致无"
    assert truncate_title("📉 美股科技股本周走势与财报影响") == "📉 美股科技股本周走势"
    assert truncate_title("短标题") == "短标题"


def test_a_title_without_chinese_is_refused():
    assert normalize_generated_title("📉 Stock Market Trends") == ""
    assert normalize_generated_title("") == ""
    assert normalize_generated_title('  "🍪 巧克力曲奇做法。"  ') == "🍪 巧克力曲奇做法"


def test_responses_are_parsed_as_json_or_one_plain_line():
    assert parse_generated_title(_res('{"title": "🩺 AI 医疗应用"}')) == "🩺 AI 医疗应用"
    assert parse_generated_title(_res('好的：\n{"title": "🎮 游戏开发心得"}')) == "🎮 游戏开发心得"
    assert parse_generated_title(_res("🎮 游戏开发心得")) == "🎮 游戏开发心得"
    assert parse_generated_title(_res('{"title": "Video Game Tips"}')) == ""
    assert parse_generated_title(_res("第一行\n第二行")) == ""
    assert parse_generated_title({"choices": []}) == ""
    assert parse_generated_title(None) == ""
