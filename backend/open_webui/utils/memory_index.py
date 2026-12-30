"""A person's saved memories and their vector index.

The memory table is what counts; the index only ranks memories by how close they are to a
question. An instance without an embedding model cannot build the index: saving, changing
and deleting a memory still work there, and a search answers with the latest memories
instead of none, so what was saved is used in later chats.
"""

import asyncio
import logging

from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.memories import Memories
from open_webui.retrieval.vector.connector import VECTOR_DB_CLIENT

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

# Memories are one-line notes: this many fit in a prompt without ranking them.
RECENT_LIMIT = 20


def _collection(user_id: str) -> str:
    return f"user-memory-{user_id}"


def _embed(request, text: str, user):
    return request.app.state.EMBEDDING_FUNCTION(text, user=user)


def index_memory(request, user, memory) -> bool:
    """Add or replace one memory in the index; False when it could not be indexed."""
    metadata = {"created_at": memory.created_at, "updated_at": memory.updated_at}
    try:
        VECTOR_DB_CLIENT.upsert(
            collection_name=_collection(user.id),
            items=[
                {
                    "id": memory.id,
                    "text": memory.content,
                    "vector": _embed(request, memory.content, user),
                    "metadata": metadata,
                }
            ],
        )
        return True
    except Exception as e:
        log.warning("Memory %s saved but not indexed: %s", memory.id, e)
        return False


def unindex_memory(user_id: str, memory_id: str) -> None:
    try:
        VECTOR_DB_CLIENT.delete(collection_name=_collection(user_id), ids=[memory_id])
    except Exception as e:
        log.warning("Memory %s deleted but still indexed: %s", memory_id, e)


def _recent(user_id: str) -> dict:
    memories = sorted(
        Memories.get_memories_by_user_id(user_id) or [],
        key=lambda m: m.updated_at or m.created_at or 0,
        reverse=True,
    )[:RECENT_LIMIT]
    return {
        "ids": [[m.id for m in memories]],
        "documents": [[m.content for m in memories]],
        "metadatas": [
            [{"created_at": m.created_at, "updated_at": m.updated_at} for m in memories]
        ],
        "distances": [[]],
    }


def find_memories(request, user, query: str, limit: int) -> dict:
    """The ``limit`` memories closest to ``query``; the latest ones when the index has no answer."""
    # With nothing saved there is nothing to find, and embedding the question would load
    # the embedding model first (about 10 s on the first message after a restart).
    if not Memories.user_has_memories(user.id):
        return {"ids": [[]], "documents": [[]], "metadatas": [[]], "distances": [[]]}
    try:
        result = VECTOR_DB_CLIENT.search(
            collection_name=_collection(user.id),
            vectors=[_embed(request, query, user)],
            limit=limit,
        )
        if hasattr(result, "model_dump"):
            result = result.model_dump()
        if result and (result.get("ids") or [[]])[0]:
            return result
    except Exception as e:
        log.warning("Memory search for user %s uses the latest memories: %s", user.id, e)
    return _recent(user.id)


def memory_on(user) -> bool:
    """The user's own switch (设置 → 记忆): off until they turn it on."""
    settings = getattr(user, "settings", None)
    ui = settings.get("ui") if isinstance(settings, dict) else getattr(settings, "ui", None)
    return bool((ui or {}).get("memory"))


def _shares_a_word(question: str, text: str) -> bool:
    from open_webui.utils.vault_notes import _STOP, _pairs, _segments

    def terms(value: str) -> set[str]:
        words, runs = _segments(value)
        return (words | {pair for run in runs for pair in _pairs(run)}) - _STOP

    return bool(terms(question) & terms(text))


# 讨论台 / 精答: the pinned memories and this many related ones
DISCUSS_RELATED = 4
DISCUSS_MEMORY_CHARS = 400


def memories_for_discussion(request, user, question: str) -> list[dict]:
    """``[{"id", "text", "pinned"}]``: what the user saved in HaloWebUI, for a discussion or a 精答,
    only while their 记忆 switch is on: every pinned one and the few closest to the question. Without
    an index the closest are those that share a word with it."""
    if not memory_on(user) or not Memories.user_has_memories(user.id):
        return []
    pinned = Memories.get_pinned_memories_by_user_id(user.id)
    out = [{"id": m.id, "text": m.content.strip()[:DISCUSS_MEMORY_CHARS], "pinned": True} for m in pinned]
    seen = {m.id for m in pinned}
    found = find_memories(request, user, question, DISCUSS_RELATED + len(pinned))
    ids, texts = ((found.get(key) or [[]])[0] or [] for key in ("ids", "documents"))
    ranked = bool((found.get("distances") or [[]])[0])
    for memory_id, text in zip(ids, texts):
        text = str(text or "").strip()
        if len(out) - len(pinned) >= DISCUSS_RELATED:
            break
        if memory_id in seen or not text or not (ranked or _shares_a_word(question, text)):
            continue
        out.append({"id": memory_id, "text": text[:DISCUSS_MEMORY_CHARS], "pinned": False})
    return [m for m in out if m["text"]]


async def memories_for_run(request, user, question: str) -> list[dict]:
    """What a discussion or a 精答 knows about the user while their 记忆 switch is on: the owner's
    Hermes 画像 (``source: "profile"``, rewritten weekly; nobody else has one), then
    ``memories_for_discussion``. In a discussion it reaches models of several companies; the user
    chose that (2026-12-30) and can leave it out of one run."""
    if not memory_on(user):
        return []
    from open_webui.utils import hermes_memory

    profile, saved = await asyncio.gather(
        hermes_memory.profile_entries(request, user),
        asyncio.to_thread(memories_for_discussion, request, user, question),
    )
    return [
        {"id": f"profile:{index}", "text": entry[:DISCUSS_MEMORY_CHARS], "pinned": False, "source": "profile"}
        for index, entry in enumerate(profile)
    ] + saved


def memories_for_chat(request, user, query: str, limit: int, profile=()) -> dict:
    """What a chat message carries while memory is on: the owner's Hermes 画像 (``profile``,
    utils/hermes_memory.py), every pinned memory (置顶), then the others find_memories picks
    (the ``limit`` closest). Pinned ones go whatever the question is, so a standing rule such as
    "answer in Chinese" is not left out because another memory matched better. Metadata tells
    them apart: ``source: profile`` and ``pinned: True``."""
    found = find_memories(request, user, query, limit)
    pinned = Memories.get_pinned_memories_by_user_id(user.id) if found["ids"][0] else []
    profile = [str(entry) for entry in profile or () if str(entry).strip()]
    if not pinned and not profile:
        return found

    ids = [f"profile:{index}" for index in range(len(profile))]
    documents = list(profile)
    metadatas = [{"source": "profile"} for _ in profile]
    pinned_ids = {m.id for m in pinned}
    ids += [m.id for m in pinned]
    documents += [m.content for m in pinned]
    metadatas += [
        {"created_at": m.created_at, "updated_at": m.updated_at, "pinned": True}
        for m in pinned
    ]
    found_ids = (found.get("ids") or [[]])[0] or []
    found_docs = (found.get("documents") or [[]])[0] or []
    found_meta = (found.get("metadatas") or [[]])[0] or []
    # find_memories already kept to ``limit`` (or the latest few without an index).
    for index, memory_id in enumerate(found_ids):
        if memory_id in pinned_ids:
            continue
        ids.append(memory_id)
        documents.append(found_docs[index] if index < len(found_docs) else "")
        metadatas.append(found_meta[index] if index < len(found_meta) else {})
    return {"ids": [ids], "documents": [documents], "metadatas": [metadatas], "distances": [[]]}
