"""What the answering model is told about a product the searched pages leave out."""

import asyncio
import pathlib
import sys
from types import SimpleNamespace

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import middleware  # noqa: E402


def _ask(monkeypatch, note):
    async def emit(_event):
        return None

    async def noop_prepare(*_args, **_kwargs):
        return None

    async def noop_ensure(*_args, **_kwargs):
        return None

    monkeypatch.setattr(middleware, "_prepare_openai_native_file_inputs", noop_prepare)
    monkeypatch.setattr(middleware, "_ensure_requested_chat_file_modes", noop_ensure)
    monkeypatch.setattr(middleware, "get_event_emitter", lambda _metadata: emit)
    monkeypatch.setattr(middleware, "get_event_call", lambda _metadata: None)
    monkeypatch.setattr(middleware, "get_task_model_id", lambda *_args, **_kwargs: "task-model")
    monkeypatch.setattr(middleware, "get_sorted_filters", lambda _model: [])
    monkeypatch.setattr(
        middleware,
        "process_filter_functions",
        lambda **kwargs: asyncio.sleep(0, (kwargs["form_data"], {})),
    )
    monkeypatch.setattr(middleware, "get_selected_skill_context", lambda *_args, **_kwargs: {
        "resolved_ids": [],
        "requested_ids": [],
        "prompt_skills": [],
        "runnable_skills": [],
    })
    monkeypatch.setattr(middleware, "build_skill_system_prompt", lambda *_args, **_kwargs: "")
    monkeypatch.setattr(middleware, "build_skill_tool_context", lambda *_args, **_kwargs: [])

    request = SimpleNamespace(
        state=SimpleNamespace(direct=False, MODELS={}),
        app=SimpleNamespace(
            state=SimpleNamespace(
                MODELS={},
                config=SimpleNamespace(
                    TASK_MODEL="",
                    TASK_MODEL_EXTERNAL="",
                    ENABLE_IMAGE_GENERATION=False,
                    USER_PERMISSIONS={},
                    ENABLE_WEB_SEARCH=True,
                    RELEVANCE_THRESHOLD=0.1,
                    RAG_TEMPLATE="Sources: {{CONTEXT}}",
                    RAG_SYSTEM_CONTEXT="",
                    ENABLE_NATIVE_WEB_SEARCH=False,
                    FILE_PROCESSING_DEFAULT_MODE="native_file",
                    DOCUMENT_PROVIDER="local_default",
                ),
            )
        ),
    )
    user = SimpleNamespace(id="user-1", email="u@example.com", name="User", role="user")
    sources = [{"source": {"id": "s"}, "document": ["Alpha page"], "metadata": [{"source": "https://a.example"}]}]

    async def search(request, form_data, extra_params, user, queries=None):
        form_data["web_search_note"] = note
        return form_data

    async def files(request, form_data, user):
        return form_data, {"sources": sources}

    monkeypatch.setattr(middleware, "chat_web_search_handler", search)
    monkeypatch.setattr(middleware, "chat_completion_files_handler", files)
    monkeypatch.setattr(middleware, "_resolve_web_search_strategy", lambda *_a, **_k: {
        "requested_mode": "halo", "effective_mode": middleware.WEB_SEARCH_MODE_HALO,
        "allow_halo_retry": False, "notification": "", "native_support": {}, "reason": ""})
    form_data = {"model": "m", "messages": [{"role": "user", "content": "Alpha 和 Beta 支持离线吗"}],
                 "features": {"web_search": True}}
    processed, _metadata, _events = asyncio.run(middleware.process_chat_payload(
        request, form_data, user, {"files": [], "files_provided": True},
        {"id": "m", "owned_by": "openai", "info": {"meta": {}}}))
    return processed


def test_the_note_stands_next_to_the_pages_and_is_not_sent_upstream(monkeypatch):
    processed = _ask(monkeypatch, "The web pages above do not mention: Beta.")
    assert "web_search_note" not in processed
    system = processed["messages"][0]
    assert system["role"] == "system" and "Alpha page" in system["content"]
    assert system["content"].rstrip().endswith("do not mention: Beta.")


def test_nothing_is_added_when_every_name_was_found(monkeypatch):
    processed = _ask(monkeypatch, "")
    assert "web_search_note" not in processed
    assert "do not mention" not in processed["messages"][0]["content"]
