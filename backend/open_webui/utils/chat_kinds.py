"""What kind of work a chat in the sidebar list is: a 讨论台 discussion, a 精答 answer, a chat a
协作台 team works for, a chat that handed a message to 精答 / 讨论 (派发方式, utils/mode_dispatch.py:
the chat stands for the run in the history, as a team's chat does), a video chat (sent from the
video studio, or one a video came back in), or a chat that made images.
The list marks them so the chat and its modes read as one list (instead of separate places), and
its type filter (GET /api/v1/chats/?kind=, chat_ids_of_kind) lists the chats of one kind."""

import logging
from typing import Iterable, Iterator

from sqlalchemy import String, cast

from open_webui.internal.db import get_db

log = logging.getLogger(__name__)

# newest chat-made gallery entries looked at for the 生图 mark
IMAGE_SCAN_LIMIT = 800
# chat ids per ``IN (...)``: SQLite before 3.32 takes at most 999 bound variables a statement
ID_CHUNK = 500

# The history's type filter: which marks each choice lists (精答 / 讨论 / 协作 / 生图 / 视频). A chat
# shows under a choice exactly when its row in the list carries one of these marks.
KIND_GROUPS: dict[str, tuple[str, ...]] = {
    "answer": ("answer", "answer_dispatch", "auto_answer"),
    "discuss": ("discuss", "discuss_dispatch", "auto_discuss"),
    "team": ("team", "auto_team"),
    "image": ("image",),
    "video": ("video",),
}


def _chunks(ids: list[str], size: int = ID_CHUNK) -> Iterator[list[str]]:
    for start in range(0, len(ids), size):
        yield ids[start : start + size]


def _studio_chat_ids(db, user_id: str, kind: str, gallery_from_chats: bool = False) -> list[str]:
    """``chatId`` of the user's newest image-studio entries of ``kind`` (IMAGE_SCAN_LIMIT)."""
    from open_webui.models.image_studio import ImageStudioItem

    query = db.query(ImageStudioItem.data).filter(
        ImageStudioItem.user_id == user_id, ImageStudioItem.kind == kind
    )
    if gallery_from_chats:
        query = query.filter(ImageStudioItem.id.like("gallery_chat_%"))
    found = []
    for (data,) in query.order_by(ImageStudioItem.created_at.desc()).limit(IMAGE_SCAN_LIMIT).all():
        chat_id = (data or {}).get("chatId") if isinstance(data, dict) else None
        if chat_id:
            found.append(chat_id)
    return found


def _image_chat_ids(db, user_id: str) -> list[str]:
    """Chats that made images (their pictures went to the gallery)."""
    return _studio_chat_ids(db, user_id, "gallery", gallery_from_chats=True)


def _video_library_chat_ids(db, user_id: str) -> list[str]:
    """Chats a video came back in (the video library)."""
    from open_webui.utils.video_library import VIDEO_KIND

    return _studio_chat_ids(db, user_id, VIDEO_KIND)


def _mark_chunk(db, user_id: str, ids: list[str], kinds: dict[str, str]) -> None:
    """The marks read from the chats themselves (and their teams), lowest precedence first."""
    from open_webui.models.agent_teams import AgentTeam
    from open_webui.models.chats import Chat
    from open_webui.utils.mode_dispatch import CHAT_META_KEY as DISPATCH_META_KEY
    from open_webui.utils.video_library import CHAT_META_KEY as VIDEO_META_KEY

    # sent from the video studio
    for (chat_id,) in (
        db.query(Chat.id)
        .filter(
            Chat.user_id == user_id,
            Chat.id.in_(ids),
            cast(Chat.meta, String).like(f'%"{VIDEO_META_KEY}"%'),
        )
        .all()
    ):
        kinds[chat_id] = "video"
    for chat_id, meta in (
        db.query(Chat.id, Chat.meta)
        .filter(
            Chat.user_id == user_id,
            Chat.id.in_(ids),
            cast(Chat.meta, String).like(f'%"{DISPATCH_META_KEY}"%'),
        )
        .all()
    ):
        handed = (meta or {}).get(DISPATCH_META_KEY) if isinstance(meta, dict) else None
        handed = handed if isinstance(handed, list) else []
        if "discuss" in handed:
            kinds[chat_id] = "discuss_dispatch"
        elif "answer" in handed:
            kinds[chat_id] = "answer_dispatch"
    for (chat_id,) in (
        db.query(AgentTeam.chat_id)
        .filter(AgentTeam.user_id == user_id, AgentTeam.chat_id.in_(ids))
        .all()
    ):
        if chat_id:
            kinds[chat_id] = "team"
    for (chat_id,) in (
        db.query(Chat.id)
        .filter(
            Chat.user_id == user_id,
            Chat.id.in_(ids),
            cast(Chat.meta, String).like('%"answer_desk"%'),
        )
        .all()
    ):
        kinds[chat_id] = "answer"
    for (chat_id,) in (
        db.query(Chat.id)
        .filter(
            Chat.user_id == user_id,
            Chat.id.in_(ids),
            cast(Chat.meta, String).like('%"discussion_room"%'),
        )
        .all()
    ):
        kinds[chat_id] = "discuss"
    for chat_id, meta in db.query(Chat.id, Chat.meta).filter(Chat.user_id == user_id, Chat.id.in_(ids)):
        route = (meta or {}).get("auto_route")
        # handed to Hermes it is an ordinary Hermes chat (the default for a new chat): no
        # mark of its own, whatever an earlier message of it was handed to stays
        if isinstance(route, dict) and route.get("mode") != "hermes":
            mode = route.get("mode")
            kinds[chat_id] = f"auto_{mode}" if mode in ("answer", "discuss", "team") else "auto"


def chat_kinds(user_id: str, chat_ids: Iterable[str]) -> dict[str, str]:
    """``{chat_id: 'discuss' | 'answer' | 'team' | 'discuss_dispatch' | 'answer_dispatch' |
    'video' | 'image' | 'auto' | 'auto_answer' | 'auto_discuss' | 'auto_team'}`` for the given chats
    (others are plain chats). 自动分流 wins over a discussion, a discussion over an answer, an
    answer over a team, a team over a message handed to 讨论 / 精答 (讨论 first), that over a video,
    a video over images. Any number of chats (read ID_CHUNK at a time). Never raises: no marks on
    failure."""
    ids = [chat_id for chat_id in dict.fromkeys(chat_ids) if chat_id]
    if not ids:
        return {}

    wanted = set(ids)
    kinds: dict[str, str] = {}
    try:
        with get_db() as db:
            for chat_id in _image_chat_ids(db, user_id):
                if chat_id in wanted:
                    kinds[chat_id] = "image"
            for chat_id in _video_library_chat_ids(db, user_id):
                if chat_id in wanted:
                    kinds[chat_id] = "video"
            # each chat is in one chunk, so its marks still apply in the order above
            for chunk in _chunks(ids):
                _mark_chunk(db, user_id, chunk, kinds)
    except Exception:
        log.exception("chat kinds")
        return {}
    return kinds


def _group_candidates(db, user_id: str, group: str) -> list[str]:
    """The user's chats carrying a sign of ``group`` (whatever else they carry)."""
    from open_webui.models.agent_teams import AgentTeam
    from open_webui.models.chats import Chat
    from open_webui.utils.mode_dispatch import CHAT_META_KEY as DISPATCH_META_KEY
    from open_webui.utils.video_library import CHAT_META_KEY as VIDEO_META_KEY

    def with_meta_key(key: str) -> list[str]:
        return [
            chat_id
            for (chat_id,) in db.query(Chat.id)
            .filter(Chat.user_id == user_id, cast(Chat.meta, String).like(f'%"{key}"%'))
            .all()
        ]

    found: list[str] = []
    if group in ("answer", "discuss", "team"):
        found += with_meta_key("auto_route")
    if group in ("answer", "discuss"):
        found += with_meta_key(DISPATCH_META_KEY)
    if group == "answer":
        found += with_meta_key("answer_desk")
    elif group == "discuss":
        found += with_meta_key("discussion_room")
    elif group == "team":
        found += [
            chat_id
            for (chat_id,) in db.query(AgentTeam.chat_id)
            .filter(AgentTeam.user_id == user_id, AgentTeam.chat_id.isnot(None))
            .all()
        ]
    elif group == "image":
        found += _image_chat_ids(db, user_id)
    elif group == "video":
        found += _video_library_chat_ids(db, user_id) + with_meta_key(VIDEO_META_KEY)
    return [chat_id for chat_id in dict.fromkeys(found) if chat_id]


def chat_ids_of_kind(user_id: str, group: str) -> list[str]:
    """The user's chats listed under the history's type filter ``group`` (a KIND_GROUPS key):
    the chats carrying a sign of it, marked by chat_kinds as the list marks them, and kept when
    that mark is one of the group's. A chat a discussion and a team both worked in is under 讨论
    only, as its row says. Archived chats and the runs' own chats are left to the list's query.
    Never raises: none on failure (or for an unknown group)."""
    wanted = KIND_GROUPS.get(group)
    if not wanted:
        return []
    try:
        with get_db() as db:
            candidates = _group_candidates(db, user_id, group)
    except Exception:
        log.exception("chat ids of kind %s", group)
        return []
    kinds = chat_kinds(user_id, candidates)
    return [chat_id for chat_id in candidates if kinds.get(chat_id) in wanted]


def chat_origins(user_id: str, chat_ids: Iterable[str]) -> dict[str, str]:
    """``{chat_id: 'telegram' | 'qqbot' | 'cli'}`` for the given chats imported from a Hermes
    session (utils/hermes_sessions.py, ``meta.hermes_session.source``); the list marks where they
    came from, whatever kind of work they are. Never raises: none on failure."""
    from open_webui.models.chats import Chat
    from open_webui.utils.hermes_sessions import HERMES_SESSION_META_KEY, SOURCES

    ids = [chat_id for chat_id in dict.fromkeys(chat_ids) if chat_id]
    origins: dict[str, str] = {}
    try:
        with get_db() as db:
            for chunk in _chunks(ids):
                for chat_id, meta in (
                    db.query(Chat.id, Chat.meta)
                    .filter(
                        Chat.user_id == user_id,
                        Chat.id.in_(chunk),
                        cast(Chat.meta, String).like(f'%"{HERMES_SESSION_META_KEY}"%'),
                    )
                    .all()
                ):
                    entry = (meta or {}).get(HERMES_SESSION_META_KEY) if isinstance(meta, dict) else None
                    source = entry.get("source") if isinstance(entry, dict) else None
                    if source in SOURCES:
                        origins[chat_id] = source
    except Exception:
        log.exception("chat origins")
        return {}
    return origins


def with_kinds(user_id: str, items: list) -> list:
    """The list rows (ChatTitleIdResponse and kin) with their ``kind`` and ``origin`` filled in."""
    ids = [getattr(item, "id", None) for item in items]
    kinds = chat_kinds(user_id, ids)
    origins = chat_origins(user_id, ids)
    for item in items:
        kind = kinds.get(getattr(item, "id", None))
        if kind:
            item.kind = kind
        origin = origins.get(getattr(item, "id", None))
        if origin:
            item.origin = origin
    return items
