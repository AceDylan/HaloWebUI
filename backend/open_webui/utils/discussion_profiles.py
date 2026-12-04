"""Model cards (选用卡): what a model is for, kept by hand on the model record.

讨论台's moderator, 精答's dispatcher and the 辅助决策模型 read the same card. It lives on the
actual model record (``info.meta.discussion_profile`` plus the editable ``meta.description``)
and is written by people, never by probing an upstream: sending synthetic test prompts to
providers to check versions or "liveness" gets accounts banned. A model is judged by the name it
is requested by, not by what the upstream reports about itself.
"""

import re

# Model families by the requested name, so a table set without the user gets different voices.
FAMILY_RE = re.compile(
    r"claude|gpt|o\d|gemini|deepseek|qwen|glm|kimi|moonshot|grok|llama|mistral|doubao|minimax|hunyuan|ernie|yi-", re.I
)
# Before cards said who may lead: the names that used to be taken for strong models.
_LEAD_NAME_RE = re.compile(r"claude|gpt", re.I)


def _text(value, limit):
    return value.strip()[:limit] if isinstance(value, str) else ""


def _meta(model: dict) -> dict:
    info = model.get("info") if isinstance(model, dict) and isinstance(model.get("info"), dict) else {}
    return info.get("meta") if isinstance(info.get("meta"), dict) else {}


def _card(model: dict) -> dict:
    raw = _meta(model).get("discussion_profile")
    return raw if isinstance(raw, dict) else {}


def family_of(name: str, card_family: str = "") -> str:
    """The card's family, else the one in the requested name, else the name itself."""
    family = _text(card_family, 60).lower()
    if family:
        return family
    match = FAMILY_RE.search(name or "")
    return match.group(0).lower() if match else str(name or "")


def planning_profile(model: dict) -> dict:
    """The card as the planners see it: bounded, whitelisted fields only."""
    raw = _card(model)
    profile = {}
    family = _text(raw.get("family"), 60)
    if family:
        profile["family"] = family
    description = _text(_meta(model).get("description"), 600)
    if description:
        profile["description"] = description
    for key in ("strengths", "suggested_roles", "limitations"):
        values = raw.get(key)
        if isinstance(values, list):
            cleaned = [_text(v, 160) for v in values[:6]]
            if any(cleaned):
                profile[key] = [v for v in cleaned if v]
    if raw.get("lead") is True:
        profile["lead"] = True
    # A card cannot override operational flags or expose arbitrary metadata.
    return profile


def is_lead(model: dict) -> bool:
    return _card(model).get("lead") is True


def default_lead(entries: list[dict], model_of) -> dict | None:
    """The model that moderates / dispatches when nobody chose one: the first whose card says
    it may lead, else the first claude / gpt by name (before any card said so), else the first.
    ``model_of(entry)`` gives the model record of an ``{"id", "name"}`` entry."""
    if not entries:
        return None
    return (
        next((e for e in entries if is_lead(model_of(e) or {})), None)
        or next((e for e in entries if _LEAD_NAME_RE.search(str(e.get("name") or ""))), None)
        or entries[0]
    )
