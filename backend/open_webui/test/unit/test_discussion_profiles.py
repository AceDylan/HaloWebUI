import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[3]))

from open_webui.utils.discussion_profiles import default_lead, family_of, planning_profile


@pytest.mark.parametrize("alias", ["grok-chat", "glm-chat", "kimi-chat", "gpt-chat"])
def test_a_model_without_a_card_is_unknown(alias):
    assert planning_profile({"id": alias}) == {}


def test_a_card_exposes_only_its_planning_fields():
    model = {"id": "glm-chat", "info": {"meta": {
        "description": "中文资料归纳", "private_value": "not-for-the-prompt",
        "discussion_profile": {"family": "glm", "strengths": ["摘要"], "suggested_roles": ["资料归纳"],
                               "limitations": ["不当主持人"], "lead": True,
                               # what the upstream says about itself is not read: the requested name is
                               "version": "deepseek-v4.1-flash-free", "verified_at": "2026-12-04",
                               "context_window": 128000, "vision": True, "private_value": "secret"}}}}
    profile = planning_profile(model)
    assert profile == {"family": "glm", "description": "中文资料归纳", "strengths": ["摘要"],
                       "suggested_roles": ["资料归纳"], "limitations": ["不当主持人"], "lead": True}


@pytest.mark.parametrize("meta", [None, [], "bad", {"discussion_profile": []},
                                  {"discussion_profile": {"strengths": "bad", "lead": "yes"}}])
def test_invalid_metadata_does_not_break_planning(meta):
    assert planning_profile({"info": {"meta": meta}}) == {}


def test_card_size_is_bounded():
    profile = planning_profile({"info": {"meta": {"description": "x" * 1000,
        "discussion_profile": {"family": "f" * 100, "strengths": ["s" * 200] * 20, "limitations": [None, {}, "", "limit"]}}}})
    assert len(profile["description"]) == 600 and len(profile["family"]) == 60
    assert len(profile["strengths"]) == 6 and all(len(s) == 160 for s in profile["strengths"])
    assert profile["limitations"] == ["limit"]


def test_the_family_is_the_cards_else_the_requested_names():
    assert family_of("glm-chat") == "glm"
    assert family_of("glm-chat", "GLM") == "glm"
    assert family_of("modelref::openai::x::deepseek-chat") == "deepseek"
    assert family_of("my-model") == "my-model"


def _entries(*names):
    return [{"id": f"conn.{n}", "name": n} for n in names]


def test_the_default_lead_follows_the_cards():
    cards = {"conn.kimi-chat": {"info": {"meta": {"discussion_profile": {"lead": True}}}}}
    entries = _entries("deepseek-chat", "gpt-chat", "kimi-chat")
    assert default_lead(entries, lambda e: cards.get(e["id"]))["name"] == "kimi-chat"
    # no card says so: the first claude / gpt, as before cards
    assert default_lead(entries, lambda e: None)["name"] == "gpt-chat"
    assert default_lead(_entries("deepseek-chat", "kimi-chat"), lambda e: None)["name"] == "deepseek-chat"
    assert default_lead([], lambda e: None) is None
