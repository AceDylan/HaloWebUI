"""The home page shows Chinese suggestion cards while the saved list is still upstream's English one."""

from open_webui.config import DEFAULT_CONFIG, HALO_PROMPT_SUGGESTIONS, shown_prompt_suggestions


def test_upstream_english_list_is_replaced():
    upstream = DEFAULT_CONFIG["ui"]["prompt_suggestions"]
    assert shown_prompt_suggestions(upstream) == HALO_PROMPT_SUGGESTIONS
    assert all("帮" in s["title"][0] or "今晚" in s["title"][0] or "讲" in s["title"][0] or "看" in s["title"][0] for s in HALO_PROMPT_SUGGESTIONS)


def test_an_edited_list_is_left_alone():
    mine = [{"title": ["Help me study", "x"], "content": "a"}, {"title": ["我的卡片", "y"], "content": "b"}]
    assert shown_prompt_suggestions(mine) == mine
    assert shown_prompt_suggestions([]) == []
