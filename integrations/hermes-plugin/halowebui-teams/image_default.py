"""HaloWebUI's 「默认生图模型」 on Hermes: the engine ``image_generate`` uses when a call names none.

  GET /v1/halo-teams/image-default   {engine, google_model, engines: [...runnable here]}
  PUT /v1/halo-teams/image-default   {engine: gpt-image|google|offiagy, google_model?}

Kept in config.yaml as ``image_gen.default_engine`` (and ``image_gen.google.model`` for google);
the tool reads it on every call and rebuilds its schema when the file changes, so it applies at
once without a restart. HaloWebUI sends it when its owner saves the setting.
"""

from __future__ import annotations

import re

from .teams import TeamError

_MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}")


def _tool():
    from tools import image_generation_tool

    return image_generation_tool


def _runnable() -> list[str]:
    tool = _tool()
    engines = ["gpt-image"]
    if tool._google_available():
        engines.append("google")
    if tool._offiagy_image_command():
        engines.append("offiagy")
    return engines


def get() -> dict:
    tool = _tool()
    return {"engine": tool._default_engine(), "google_model": tool._google_settings()["model"],
            "engines": _runnable()}


def put(body: dict) -> dict:
    from .gateway_ctl import config_lock

    with config_lock():
        return _put(body)


def _put(body: dict) -> dict:
    from .gateway_ctl import _read_raw, _write_raw

    engine = str((body or {}).get("engine") or "").strip().lower()
    if engine not in _tool().ENGINES:
        raise TeamError(400, f"不认识的生图引擎：{engine[:40] or '空'}")
    if engine not in _runnable():
        raise TeamError(400, {"google": "Hermes 没配 Google 生图（config.yaml 的 image_gen.google.api_key）",
                              "offiagy": "这台机器上没装 offiagy-image"}.get(engine, "这个引擎现在用不了"))
    model = str((body or {}).get("google_model") or "").strip()
    if model and not _MODEL.fullmatch(model):
        raise TeamError(400, "Google 模型名不对")
    raw = _read_raw()
    section = raw.get("image_gen")
    if section is not None and not isinstance(section, dict):
        raise TeamError(400, "config.yaml 的 image_gen 不是映射，先手动修好")
    section = raw.setdefault("image_gen", {})
    section["default_engine"] = engine
    if engine == "google" and model:
        google = section.get("google")
        if google is not None and not isinstance(google, dict):
            raise TeamError(400, "config.yaml 的 image_gen.google 不是映射，先手动修好")
        section.setdefault("google", {})["model"] = model
    _write_raw(raw)
    return get()
