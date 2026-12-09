import asyncio
import json
import socketio
import logging
import sys
import time
import uuid
from types import SimpleNamespace
from redis import asyncio as aioredis

from open_webui.models.users import Users, UserNameResponse
from open_webui.models.notes import Notes
from open_webui.utils.access_control import can_read_resource
from open_webui.models.channels import Channels
from open_webui.models.chats import Chats, chat_write_lock
from open_webui.utils.chat_db import run_chat_db
from open_webui.utils.redis import (
    get_sentinels_from_env,
    get_sentinel_url_from_env,
)

from open_webui.env import (
    ENABLE_WEBSOCKET_SUPPORT,
    WEBSOCKET_MANAGER,
    WEBSOCKET_REDIS_URL,
    WEBSOCKET_REDIS_LOCK_TIMEOUT,
    WEBSOCKET_EVENT_CALLER_TIMEOUT,
    WEBSOCKET_SENTINEL_PORT,
    WEBSOCKET_SENTINEL_HOSTS,
    REDIS_KEY_PREFIX,
    REDIS_CLUSTER_MODE,
)
from open_webui.utils.auth import decode_token
from open_webui.socket.utils import RedisDict, RedisLock

from open_webui.env import (
    GLOBAL_LOG_LEVEL,
    SRC_LOG_LEVELS,
)


logging.basicConfig(stream=sys.stdout, level=GLOBAL_LOG_LEVEL)
log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["SOCKET"])


if WEBSOCKET_MANAGER == "redis":
    if WEBSOCKET_SENTINEL_HOSTS:
        mgr = socketio.AsyncRedisManager(
            get_sentinel_url_from_env(
                WEBSOCKET_REDIS_URL, WEBSOCKET_SENTINEL_HOSTS, WEBSOCKET_SENTINEL_PORT
            )
        )
    else:
        mgr = socketio.AsyncRedisManager(WEBSOCKET_REDIS_URL)
    sio = socketio.AsyncServer(
        cors_allowed_origins=[],
        async_mode="asgi",
        transports=(["websocket"] if ENABLE_WEBSOCKET_SUPPORT else ["polling"]),
        allow_upgrades=ENABLE_WEBSOCKET_SUPPORT,
        always_connect=True,
        client_manager=mgr,
    )
else:
    sio = socketio.AsyncServer(
        cors_allowed_origins=[],
        async_mode="asgi",
        transports=(["websocket"] if ENABLE_WEBSOCKET_SUPPORT else ["polling"]),
        allow_upgrades=ENABLE_WEBSOCKET_SUPPORT,
        always_connect=True,
    )


# Timeout duration in seconds
TIMEOUT_DURATION = 3

# Dictionary to maintain the user pool

if WEBSOCKET_MANAGER == "redis":
    log.debug("Using Redis to manage websockets.")
    redis_sentinels = get_sentinels_from_env(
        WEBSOCKET_SENTINEL_HOSTS, WEBSOCKET_SENTINEL_PORT
    )
    SESSION_POOL = RedisDict(
        f"{REDIS_KEY_PREFIX}session_pool",
        redis_url=WEBSOCKET_REDIS_URL,
        redis_sentinels=redis_sentinels,
        cluster_mode=REDIS_CLUSTER_MODE,
    )
    USER_POOL = RedisDict(
        f"{REDIS_KEY_PREFIX}user_pool",
        redis_url=WEBSOCKET_REDIS_URL,
        redis_sentinels=redis_sentinels,
        cluster_mode=REDIS_CLUSTER_MODE,
    )
    USAGE_POOL = RedisDict(
        f"{REDIS_KEY_PREFIX}usage_pool",
        redis_url=WEBSOCKET_REDIS_URL,
        redis_sentinels=redis_sentinels,
        cluster_mode=REDIS_CLUSTER_MODE,
    )
    TAB_VISIBILITY = RedisDict(
        f"{REDIS_KEY_PREFIX}tab_visibility",
        redis_url=WEBSOCKET_REDIS_URL,
        redis_sentinels=redis_sentinels,
        cluster_mode=REDIS_CLUSTER_MODE,
    )

    clean_up_lock = RedisLock(
        redis_url=WEBSOCKET_REDIS_URL,
        lock_name=f"{REDIS_KEY_PREFIX}usage_cleanup_lock",
        timeout_secs=WEBSOCKET_REDIS_LOCK_TIMEOUT,
        redis_sentinels=redis_sentinels,
        cluster_mode=REDIS_CLUSTER_MODE,
    )
    aquire_func = clean_up_lock.aquire_lock
    renew_func = clean_up_lock.renew_lock
    release_func = clean_up_lock.release_lock
else:
    SESSION_POOL = {}
    USER_POOL = {}
    USAGE_POOL = {}
    TAB_VISIBILITY = {}
    aquire_func = release_func = renew_func = lambda: True


# TAB_VISIBILITY: socket id -> {"visible": bool, "since": epoch seconds of the
# last change}, as the tab reported it (document.visibilityState) in its
# handshake and on every visibilitychange. utils/presence.py reads it to tell a
# desktop tab left open in a background window from one in front of someone; a
# socket without a record has never reported and counts as visible there.
# A client may claim any hidden duration; a day already reads as "away".
MAX_REPORTED_HIDDEN_SECONDS = 24 * 3600


def record_tab_visibility(sid, report) -> None:
    """Store a tab's visibility report: {"visible": bool, "hidden_ms": int}.

    ``hidden_ms`` is how long the page has been hidden by the browser's clock, so
    a hidden tab that reconnects (server restart, network blip) keeps the time it
    went away instead of starting over. Anything malformed is ignored."""
    if not sid or not isinstance(report, dict):
        return
    visible = report.get("visible")
    if not isinstance(visible, bool):
        return
    now = time.time()
    since = now
    if not visible:
        try:
            hidden_seconds = float(report.get("hidden_ms") or 0) / 1000.0
        except (TypeError, ValueError):
            hidden_seconds = 0.0
        if hidden_seconds != hidden_seconds:  # NaN
            hidden_seconds = 0.0
        since = now - min(max(hidden_seconds, 0.0), MAX_REPORTED_HIDDEN_SECONDS)
    try:
        TAB_VISIBILITY[sid] = {"visible": visible, "since": since}
    except Exception as e:
        log.debug(f"tab visibility not recorded for {sid}: {e}")


def forget_tab_visibility(sid) -> None:
    try:
        del TAB_VISIBILITY[sid]
    except KeyError:
        pass
    except Exception as e:
        log.debug(f"tab visibility not cleared for {sid}: {e}")


def get_tab_visibility(sid):
    """The tab's last visibility report, or None when it never sent one."""
    return TAB_VISIBILITY.get(sid)


async def periodic_usage_pool_cleanup():
    if not aquire_func():
        log.debug("Usage pool cleanup lock already exists. Not running it.")
        return
    log.debug("Running periodic_usage_pool_cleanup")
    try:
        while True:
            if not renew_func():
                log.error(f"Unable to renew cleanup lock. Exiting usage pool cleanup.")
                raise Exception("Unable to renew usage pool cleanup lock.")

            now = int(time.time())
            send_usage = False
            for model_id, connections in list(USAGE_POOL.items()):
                # Creating a list of sids to remove if they have timed out
                expired_sids = [
                    sid
                    for sid, details in connections.items()
                    if now - details["updated_at"] > TIMEOUT_DURATION
                ]

                for sid in expired_sids:
                    del connections[sid]

                if not connections:
                    log.debug(f"Cleaning up model {model_id} from usage pool")
                    del USAGE_POOL[model_id]
                else:
                    USAGE_POOL[model_id] = connections

                send_usage = True

            if send_usage:
                # Emit updated usage information after cleaning
                await sio.emit("usage", {"models": get_models_in_use()})

            await asyncio.sleep(TIMEOUT_DURATION)
    finally:
        release_func()


app = socketio.ASGIApp(
    sio,
    socketio_path="/ws/socket.io",
)


def get_models_in_use():
    # List models that are currently in use
    models_in_use = list(USAGE_POOL.keys())
    return models_in_use


@sio.on("usage")
async def usage(sid, data):
    model_id = data["model"]
    # Record the timestamp for the last update
    current_time = int(time.time())

    # Store the new usage data and task
    USAGE_POOL[model_id] = {
        **(USAGE_POOL[model_id] if model_id in USAGE_POOL else {}),
        sid: {"updated_at": current_time},
    }

    # Broadcast the usage data to all clients
    await sio.emit("usage", {"models": get_models_in_use()})


@sio.event
async def connect(sid, environ, auth):
    user = None
    # Before the socket is registered: presence must never see this tab
    # counted but not yet reported (it would read as visible for a moment).
    if isinstance(auth, dict):
        record_tab_visibility(sid, auth.get("visibility"))
    if auth and "token" in auth:
        data = decode_token(auth["token"])

        if data is not None and "id" in data:
            user = Users.get_user_by_id(data["id"])

        if user:
            SESSION_POOL[sid] = user.model_dump()
            if user.id in USER_POOL:
                USER_POOL[user.id] = USER_POOL[user.id] + [sid]
            else:
                USER_POOL[user.id] = [sid]

            # print(f"user {user.name}({user.id}) connected with session ID {sid}")
            await sio.emit("user-list", {"user_ids": list(USER_POOL.keys())})
            await sio.emit("usage", {"models": get_models_in_use()})


@sio.on("user-join")
async def user_join(sid, data):

    auth = data["auth"] if "auth" in data else None
    if not auth or "token" not in auth:
        return

    data = decode_token(auth["token"])
    if data is None or "id" not in data:
        return

    user = Users.get_user_by_id(data["id"])
    if not user:
        return

    SESSION_POOL[sid] = user.model_dump()
    if user.id in USER_POOL:
        USER_POOL[user.id] = USER_POOL[user.id] + [sid]
    else:
        USER_POOL[user.id] = [sid]

    # Join all the channels
    channels = Channels.get_channels_by_user_id(user.id)
    log.debug(f"{channels=}")
    for channel in channels:
        await sio.enter_room(sid, f"channel:{channel.id}")

    # print(f"user {user.name}({user.id}) connected with session ID {sid}")

    await sio.emit("user-list", {"user_ids": list(USER_POOL.keys())})
    return {"id": user.id, "name": user.name}


@sio.on("presence:visibility")
async def presence_visibility(sid, data):
    # Any socket, registered or not: presence also counts the tab that sent a
    # request by its session id (see utils/presence.py).
    record_tab_visibility(sid, data)


@sio.on("join-channels")
async def join_channel(sid, data):
    auth = data["auth"] if "auth" in data else None
    if not auth or "token" not in auth:
        return

    data = decode_token(auth["token"])
    if data is None or "id" not in data:
        return

    user = Users.get_user_by_id(data["id"])
    if not user:
        return

    # Join all the channels
    channels = Channels.get_channels_by_user_id(user.id)
    log.debug(f"{channels=}")
    for channel in channels:
        await sio.enter_room(sid, f"channel:{channel.id}")


@sio.on("channel-events")
async def channel_events(sid, data):
    room = f"channel:{data['channel_id']}"
    participants = sio.manager.get_participants(
        namespace="/",
        room=room,
    )

    sids = [sid for sid, _ in participants]
    if sid not in sids:
        return

    event_data = data["data"]
    event_type = event_data["type"]

    if event_type == "typing":
        await sio.emit(
            "channel-events",
            {
                "channel_id": data["channel_id"],
                "message_id": data.get("message_id", None),
                "data": event_data,
                "user": UserNameResponse(**SESSION_POOL[sid]).model_dump(),
            },
            room=room,
        )


@sio.on("user-list")
async def user_list(sid):
    await sio.emit("user-list", {"user_ids": list(USER_POOL.keys())})


############################
# Note collaboration events
############################


@sio.on("note:join")
async def note_join(sid, data):
    """User opens a note for editing — join the note room and broadcast presence."""
    if sid not in SESSION_POOL:
        return
    note_id = data.get("note_id")
    if not note_id:
        return

    user = SESSION_POOL[sid]

    def can_join():
        scope = Notes.get_note_read_scope(note_id)
        actor = SimpleNamespace(id=user["id"], role=user.get("role"))
        return bool(scope and can_read_resource(actor, scope))

    if not await asyncio.to_thread(can_join):
        return
    room = f"note:{note_id}"
    await sio.enter_room(sid, room)

    await sio.emit(
        "note-events",
        {
            "note_id": note_id,
            "data": {"type": "presence:join"},
            "user": {"id": user["id"], "name": user["name"], "profile_image_url": user.get("profile_image_url", "")},
        },
        room=room,
        skip_sid=sid,
    )

    # Send current participants to the joining user
    participants = sio.manager.get_participants(namespace="/", room=room)
    editors = []
    seen = set()
    for p_sid, _ in participants:
        p_user = SESSION_POOL.get(p_sid)
        if p_user and p_user["id"] not in seen and p_sid != sid:
            seen.add(p_user["id"])
            editors.append({"id": p_user["id"], "name": p_user["name"], "profile_image_url": p_user.get("profile_image_url", "")})

    await sio.emit(
        "note-events",
        {
            "note_id": note_id,
            "data": {"type": "presence:list", "editors": editors},
        },
        to=sid,
    )


@sio.on("note:leave")
async def note_leave(sid, data):
    """User closes a note — leave the room and broadcast."""
    if sid not in SESSION_POOL:
        return
    note_id = data.get("note_id")
    if not note_id:
        return

    room = f"note:{note_id}"
    user = SESSION_POOL[sid]
    if not any(member == sid for member, _ in sio.manager.get_participants(namespace="/", room=room)):
        return
    await sio.leave_room(sid, room)

    await sio.emit(
        "note-events",
        {
            "note_id": note_id,
            "data": {"type": "presence:leave"},
            "user": {"id": user["id"], "name": user["name"], "profile_image_url": user.get("profile_image_url", "")},
        },
        room=room,
    )


@sio.on("note:typing")
async def note_typing(sid, data):
    """Typing indicator for collaborative editing."""
    if sid not in SESSION_POOL:
        return
    note_id = data.get("note_id")
    if not note_id:
        return

    room = f"note:{note_id}"
    participants = sio.manager.get_participants(namespace="/", room=room)
    if sid not in [s for s, _ in participants]:
        return

    user = SESSION_POOL[sid]
    await sio.emit(
        "note-events",
        {
            "note_id": note_id,
            "data": {"type": "typing"},
            "user": {"id": user["id"], "name": user["name"], "profile_image_url": user.get("profile_image_url", "")},
        },
        room=room,
        skip_sid=sid,
    )


@sio.event
async def disconnect(sid):
    forget_tab_visibility(sid)
    if sid in SESSION_POOL:
        user = SESSION_POOL[sid]
        del SESSION_POOL[sid]

        user_id = user["id"]
        USER_POOL[user_id] = [_sid for _sid in USER_POOL[user_id] if _sid != sid]

        if len(USER_POOL[user_id]) == 0:
            del USER_POOL[user_id]

        await sio.emit("user-list", {"user_ids": list(USER_POOL.keys())})
    else:
        pass
        # print(f"Unknown session ID {sid} disconnected")


def _merge_message_files(existing, incoming) -> list[dict]:
    merged: list[dict] = []
    seen: set[str] = set()

    for file in [*(existing or []), *(incoming or [])]:
        item = None

        if isinstance(file, str):
            raw_url = file.strip()
            if raw_url.startswith("data:image/"):
                item = {"type": "image", "url": raw_url}
        elif isinstance(file, dict):
            item = json.loads(json.dumps(file, ensure_ascii=False, default=str))

        if not item:
            continue

        key = json.dumps(item, ensure_ascii=False, sort_keys=True)
        if key in seen:
            continue

        seen.add(key)
        merged.append(item)

    return merged


_PERSISTED_EVENT_TYPES = {"status", "message", "replace", "files", "chat:message:files"}


def _persist_chat_event(request_info: dict, event_data: dict) -> None:
    """Store what a chat event changes in its message (runs on the chat-write pool).

    The read and the write of an appended message or merged file list happen under
    the chat's write lock, so they stay one step against every other writer."""
    chat_id = request_info["chat_id"]
    message_id = request_info["message_id"]
    event_type = event_data.get("type")
    data = event_data.get("data", {}) or {}
    with chat_write_lock(chat_id):
        if event_type == "status":
            Chats.add_message_status_to_chat_by_id_and_message_id(chat_id, message_id, data)

        if event_type == "message":
            message = Chats.get_message_by_id_and_message_id(chat_id, message_id)
            if message:
                content = message.get("content", "")
                content += data.get("content", "")
                Chats.upsert_message_to_chat_by_id_and_message_id(
                    chat_id, message_id, {"content": content}
                )

        if event_type == "replace":
            Chats.upsert_message_to_chat_by_id_and_message_id(
                chat_id, message_id, {"content": data.get("content", "")}
            )

        if event_type in {"files", "chat:message:files"}:
            message = Chats.get_message_by_id_and_message_id(chat_id, message_id) or {}
            merged_files = _merge_message_files(message.get("files"), data.get("files", []))
            if merged_files:
                Chats.upsert_message_to_chat_by_id_and_message_id(
                    chat_id, message_id, {"files": merged_files}
                )


def get_event_emitter(request_info, update_db=True):
    async def __event_emitter__(event_data):
        user_id = request_info["user_id"]

        session_ids = list(
            set(
                USER_POOL.get(user_id, [])
                + (
                    [request_info.get("session_id")]
                    if request_info.get("session_id")
                    else []
                )
            )
        )

        if update_db and event_data.get("type") in _PERSISTED_EVENT_TYPES:
            # On the chat-write pool, so a status burst from a tool run does not
            # stall the event loop; awaited, so this caller's writes keep their order.
            await run_chat_db(_persist_chat_event, request_info, event_data)

        event_id = str(uuid.uuid4())
        for session_id in session_ids:
            await sio.emit(
                "chat-events",
                {
                    "event_id": event_id,
                    "chat_id": request_info.get("chat_id", None),
                    "message_id": request_info.get("message_id", None),
                    "data": event_data,
                },
                to=session_id,
            )

    return __event_emitter__


def get_event_call(request_info):
    async def __event_caller__(event_data):
        response = await sio.call(
            "chat-events",
            {
                "chat_id": request_info.get("chat_id", None),
                "message_id": request_info.get("message_id", None),
                "data": event_data,
            },
            to=request_info["session_id"],
            timeout=WEBSOCKET_EVENT_CALLER_TIMEOUT,
        )
        return response

    return __event_caller__


get_event_caller = get_event_call


def get_user_id_from_session_pool(sid):
    user = SESSION_POOL.get(sid)
    if user:
        return user["id"]
    return None


def get_user_ids_from_room(room):
    active_session_ids = sio.manager.get_participants(
        namespace="/",
        room=room,
    )

    active_user_ids = list(
        set(
            [SESSION_POOL.get(session_id[0])["id"] for session_id in active_session_ids]
        )
    )
    return active_user_ids


def get_active_status_by_user_id(user_id):
    if user_id in USER_POOL:
        return True
    return False


def get_session_ids_by_user_id(user_id) -> list:
    """The user's registered sockets (one per tab, possibly listed twice)."""
    return list(USER_POOL.get(user_id, []) or [])
