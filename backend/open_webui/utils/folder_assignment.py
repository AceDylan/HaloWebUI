"""Automatic chat folder assignment.

Runs right after a reply on the title-generation cadence (user turn 1, then
every multiple of 3) and asks the configured task model to pick ONE of the
user's existing top-level folders for the chat, or ``null``.

Rules (kept deliberately small and testable):

* ``chat.meta.folder_assignment`` carries ``source`` (``auto`` | ``manual``),
  ``evaluations``, the last evaluated turn / message id and ``last_status``
  (``assigned``, ``empty``, ``no_match``, ``timeout``, ``error``...), so a chat
  left outside the folders shows why.
* ``manual`` is written by the sidebar move / remove endpoint and freezes the
  chat forever. A chat that sits in a folder without any marker is treated as
  manual as well.
* ``auto`` chats may be corrected while ``successful_evaluations`` is below
  :data:`MAX_AUTO_EVALUATIONS`. A ``null`` answer never moves a chat out of
  its folder. ``evaluations`` counts attempts for diagnosis; failed attempts
  can retry on the next user turn without spending the classification budget.
* Old chats are never back-filled; an unmarked, unfoldered chat starts being
  evaluated at the next title milestone it reaches and then gets the usual
  budget of three evaluations at consecutive milestones.
* A milestone that passed without an evaluation (a runner report landed on
  it) is made up at the next turn that runs the background tasks.
* The model only ever chooses among the caller's own existing folders; it
  cannot create folders. Sub-folders are not candidates in this first version.
* The default folders are created once per user, the first time the
  feature runs for a user who has no folders at all. Deleting them is final.
  The two about running this server (Hermes ops, HaloWebUI development) are
  for admins only; other members get the four everyday ones.
* Importing a Hermes session (``on_import``, utils/hermes_sessions.py) is an
  evaluation point of its own, whatever turn count the session has; every
  other rule stays. An import never creates folders and, without any,
  records nothing.

Everything that touches the database or the model goes through
:class:`FolderAssignmentDeps`, so the orchestration can be unit-tested with
fakes and the middleware glue stays a few lines.
"""

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from open_webui.env import (
    FOLDER_AUTO_ASSIGNMENT_TIMEOUT,
    FOLDER_MAX_ITEM_COUNT,
    SRC_LOG_LEVELS,
)
from open_webui.models.chats import Chats, get_folder_assignment_metadata, is_message_on_current_branch

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MAIN"])


MAX_AUTO_EVALUATIONS = 3
SUCCESSFUL_STATUSES = {"assigned", "unchanged", "no_match"}
RETRYABLE_STATUSES = {"timeout", "error", "empty", "invalid", "no_candidates", "candidate_gone", "folder_full"}
USER_INFO_KEY = "folder_auto_assignment"
PRESETS_VERSION = 1

# Fixed top-level folders. Names are what the model sees and must echo back;
# descriptions are stored in ``folder.meta.description`` and shown to the
# model as the folder's purpose. Renaming a folder later is fine: candidates
# are always read back from the database. ``admin_only`` folders are about
# running this server and only made for admins.
DEFAULT_FOLDER_PRESETS = (
    {
        "key": "ops",
        "name": "服务器与 Hermes 运维",
        "description": "服务状态、reclaude、YCE、CCG、定时任务、配置与密钥、额度与故障排查",
        "admin_only": True,
    },
    {
        "key": "halowebui",
        "name": "HaloWebUI 开发",
        "description": "本项目 HaloWebUI 的修复、同步、功能改造、构建与部署",
        "admin_only": True,
    },
    {
        "key": "coding",
        "name": "编程与技术问答",
        "description": "通用语言语法、Linux 命令、算法题等技术问题，不针对本机服务",
    },
    {
        "key": "image",
        "name": "图片生成",
        "description": "出图、写真、图解、图像模型调试与分辨率排查",
    },
    {
        "key": "news",
        "name": "资讯与热点",
        "description": "新闻、贴吧热帖、灾情、产品上线时间等外部信息查询",
    },
    {
        "key": "life",
        "name": "生活与闲聊",
        "description": "小说剧情、节日习俗、益智题、助手能力试探等",
    },
)

NULL_ANSWERS = {"", "null", "none", "no", "n/a", "无", "不归类", "不分组", "未分组"}

_DETAILS_BLOCK_RE = re.compile(r"<details\b[^>]*>.*?</details>", re.S | re.I)
_TEMPLATE_VAR_RE = re.compile(r"{{(FOLDER_OPTIONS|CHAT_TITLE|CHAT_HISTORY)}}")


####################
# Eligibility
####################


def is_folder_assignment_milestone(user_message_count: Any) -> bool:
    """Same cadence as the frontend title milestones: turn 1, then 3, 6, 9..."""
    if isinstance(user_message_count, bool) or not isinstance(user_message_count, int):
        return False
    return user_message_count >= 1 and (
        user_message_count == 1 or user_message_count % 3 == 0
    )


def _last_milestone_before(user_message_count: int) -> int:
    """The latest milestone strictly before this turn (0 when there is none)."""
    previous = user_message_count - 1
    if previous >= 3:
        return previous - previous % 3
    return 1 if previous >= 1 else 0


def missed_folder_assignment_milestone(
    last_user_message_count: Any, user_message_count: Any
) -> bool:
    """A milestone fell between the last evaluation and this turn without being
    evaluated. Runner reports count as a user turn but skip the background
    tasks, so a report landing on turn 6 would otherwise push the next
    evaluation to turn 9."""
    for value in (last_user_message_count, user_message_count):
        if isinstance(value, bool) or not isinstance(value, int):
            return False
    return _last_milestone_before(user_message_count) > last_user_message_count


def get_evaluation_count(meta: Optional[dict]) -> int:
    evaluations = get_folder_assignment_metadata(meta).get("evaluations")
    if isinstance(evaluations, bool) or not isinstance(evaluations, int):
        return 0
    return max(evaluations, 0)


def get_successful_evaluation_count(meta: Optional[dict]) -> int:
    assignment = get_folder_assignment_metadata(meta)
    successes = assignment.get("successful_evaluations")
    if isinstance(successes, int) and not isinstance(successes, bool):
        return max(successes, 0)
    # Legacy records counted failures too. Only the last failure is provable;
    # discount that one without guessing the outcomes of earlier attempts.
    return max(0, get_evaluation_count(meta) - int(assignment.get("last_status") in RETRYABLE_STATUSES))


def can_auto_assign_folder(
    folder_id: Optional[str],
    meta: Optional[dict],
    user_message_count: Any,
    message_id: Optional[str] = None,
    *,
    retry_failed: bool = False,
    on_import: bool = False,
) -> bool:
    """Allow milestones, new-turn/branch retries, or one explicit completion recovery.

    Ordinary duplicate callbacks still skip the same message after a failure.
    ``on_import``: an import is the evaluation point instead of a milestone;
    the rest applies unchanged (manual wins, a legacy folder counts as
    manual, the budget, no stale turn count, the same message only again
    after a failed attempt).
    """
    if isinstance(user_message_count, bool) or not isinstance(user_message_count, int) or user_message_count < 1:
        return False
    assignment = get_folder_assignment_metadata(meta)
    source = assignment.get("source")

    retry = assignment.get("last_status") in RETRYABLE_STATUSES
    if not on_import and not retry and not is_folder_assignment_milestone(
        user_message_count
    ) and not missed_folder_assignment_milestone(
        assignment.get("last_user_message_count"), user_message_count
    ):
        return False
    retry_failed = retry_failed or on_import

    if source == "manual":
        return False
    if not assignment:
        # Never evaluated. Chats already sitting in a folder were put there by
        # hand before markers existed, so leave them alone.
        return not folder_id
    if source != "auto":
        return False

    if get_successful_evaluation_count(meta) >= MAX_AUTO_EVALUATIONS:
        return False

    last_message_id = assignment.get("last_message_id")
    same_message = bool(message_id and message_id == last_message_id)
    if same_message and not (retry and retry_failed):
        return False

    last_user_message_count = assignment.get("last_user_message_count")
    if isinstance(last_user_message_count, int) and not isinstance(last_user_message_count, bool):
        if user_message_count < last_user_message_count:
            return False
        if user_message_count == last_user_message_count:
            regenerated = bool(message_id and last_message_id and not same_message)
            if not retry or not (retry_failed or regenerated):
                return False

    return True


def never_sorted_into_folder(folder_id: Optional[str], meta: Optional[dict]) -> bool:
    """Outside every folder and never sorted: no marker at all, or only failed
    automatic attempts. A chat put in or taken out of a folder by hand, or
    one a valid classification has seen, is not."""
    if folder_id:
        return False
    assignment = get_folder_assignment_metadata(meta)
    if not assignment:
        return True
    return (
        assignment.get("source") == "auto"
        and assignment.get("last_status") in RETRYABLE_STATUSES
        and get_successful_evaluation_count(meta) == 0
    )


####################
# Candidates & prompt
####################


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def build_folder_candidates(folders: Optional[list]) -> list[dict]:
    """Top-level folders of one user, in creation order, with their purpose."""
    candidates = []
    for folder in folders or []:
        if _get(folder, "parent_id"):
            continue
        name = str(_get(folder, "name") or "").strip()
        folder_id = _get(folder, "id")
        if not name or not folder_id:
            continue
        meta = _get(folder, "meta") or {}
        description = ""
        if isinstance(meta, dict):
            description = str(meta.get("description") or "").strip()
        candidates.append(
            {
                "id": folder_id,
                "name": name,
                "description": description,
                "_order": (int(_get(folder, "created_at") or 0), name),
            }
        )

    candidates.sort(key=lambda candidate: candidate["_order"])
    for candidate in candidates:
        candidate.pop("_order", None)
    return candidates


def format_folder_options(candidates: list[dict]) -> str:
    lines = []
    for candidate in candidates:
        name = str(candidate.get("name") or "").strip()
        if not name:
            continue
        description = str(candidate.get("description") or "").strip()
        lines.append(f"- {name}: {description}" if description else f"- {name}")
    return "\n".join(lines)


def _message_text(message: dict) -> str:
    content = message.get("content")
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text") or ""))
        content = "\n".join(parts)
    text = str(content or "")
    text = _DETAILS_BLOCK_RE.sub("", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    return re.sub(r"\s+", " ", text).strip()


def format_chat_history(
    messages: Optional[list[dict]],
    *,
    max_messages: int = 8,
    max_chars_per_message: int = 500,
    max_total_chars: int = 3000,
) -> str:
    """Compact transcript for the classifier: last N messages, each clipped."""
    rows = []
    for message in (messages or [])[-max_messages:]:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "").upper() or "MESSAGE"
        text = _message_text(message)
        if not text:
            continue
        if max_chars_per_message > 0 and len(text) > max_chars_per_message:
            text = text[:max_chars_per_message] + "…"
        rows.append(f"{role}: {text}")

    history = "\n".join(rows)
    if max_total_chars > 0 and len(history) > max_total_chars:
        history = history[-max_total_chars:]
    return history


def folder_assignment_template(
    template: str,
    candidates: list[dict],
    title: Optional[str],
    messages: Optional[list[dict]],
) -> str:
    values = {
        "FOLDER_OPTIONS": format_folder_options(candidates),
        "CHAT_TITLE": str(title or "").strip() or "(none)",
        "CHAT_HISTORY": format_chat_history(messages),
    }
    return _TEMPLATE_VAR_RE.sub(lambda match: values[match.group(1)], template)


####################
# Response parsing
####################


def parse_completion_text(res: Any) -> str:
    if not isinstance(res, dict):
        return ""
    choices = res.get("choices") or []
    if len(choices) != 1 or not isinstance(choices[0], dict):
        return ""
    message = choices[0].get("message") or {}
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "\n".join(
            str(item.get("text") or "")
            for item in content
            if isinstance(item, dict) and item.get("type") == "text"
        )
    return str(content or "").strip()


def parse_folder_choice(text: Optional[str], candidates: list[dict]) -> Optional[dict]:
    """Map the model answer onto exactly one candidate, or None.

    Accepts ``{"folder": "name"}``, ``{"folder": null}`` or a bare folder name.
    Anything that is not an exact (or unique case-insensitive) match of an
    existing candidate name is treated as "leave the chat where it is"."""
    text = str(text or "").strip()
    if not text:
        return None

    answer: Any = text
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(text[start : end + 1])
        except Exception:
            data = None
        if isinstance(data, dict):
            answer = data.get("folder")

    if answer is None or not isinstance(answer, str):
        return None
    answer = answer.strip().strip("\"'`").strip()
    if answer.casefold() in NULL_ANSWERS:
        return None

    exact = [candidate for candidate in candidates if candidate.get("name") == answer]
    if len(exact) == 1:
        return exact[0]
    folded = [
        candidate
        for candidate in candidates
        if str(candidate.get("name") or "").casefold() == answer.casefold()
    ]
    if len(folded) == 1:
        return folded[0]
    return None


def is_explicit_no_folder(text: str) -> bool:
    """A valid abstention consumes an evaluation; malformed/unknown choices do not."""
    text = text.strip()
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(text[start:end + 1])
        except (ValueError, TypeError):
            return False
        if not isinstance(data, dict) or "folder" not in data:
            return False
        answer = data["folder"]
        return answer is None or (isinstance(answer, str) and answer.strip().casefold() in NULL_ANSWERS)
    return bool(text) and text.strip("\"'`").strip().casefold() in NULL_ANSWERS


####################
# Dependencies
####################


@dataclass
class FolderAssignmentDeps:
    call_model: Callable[[dict], Awaitable[Any]]
    get_chat: Callable[[str, str], Any]
    get_folders: Callable[[str], list]
    get_folder: Callable[[str, str], Any]
    insert_folder: Callable[[str, str, dict], Any]
    count_folder_chats: Callable[[str, str], int]
    commit_assignment: Callable[..., Any]
    get_user_info: Callable[[str], dict]
    patch_user_info: Callable[[str, dict], Any]
    # Whether the user is an admin (gets the ``admin_only`` preset folders too).
    is_admin: Callable[[str], bool] = lambda _user_id: False
    enabled: bool = True
    timeout: float = FOLDER_AUTO_ASSIGNMENT_TIMEOUT
    max_item_count: int = FOLDER_MAX_ITEM_COUNT


def build_default_deps(
    call_model: Callable[[dict], Awaitable[Any]], *, enabled: bool = True
) -> FolderAssignmentDeps:
    from open_webui.models.folders import Folders
    from open_webui.models.users import Users

    def get_user_info(user_id: str) -> dict:
        user = Users.get_user_by_id(user_id)
        info = getattr(user, "info", None) if user else None
        return info if isinstance(info, dict) else {}

    def is_admin(user_id: str) -> bool:
        user = Users.get_user_by_id(user_id)
        return getattr(user, "role", None) == "admin"

    return FolderAssignmentDeps(
        call_model=call_model,
        get_chat=Chats.get_chat_by_id_and_user_id,
        get_folders=Folders.get_folders_by_user_id,
        get_folder=Folders.get_folder_by_id_and_user_id,
        insert_folder=lambda user_id, name, meta: Folders.insert_new_folder(
            user_id, name, None, meta
        ),
        count_folder_chats=Chats.count_chats_by_folder_id_and_user_id,
        commit_assignment=Chats.update_chat_folder_assignment_by_id_and_user_id,
        get_user_info=get_user_info,
        patch_user_info=Users.patch_user_info_by_id,
        is_admin=is_admin,
        enabled=enabled,
    )


@dataclass
class FolderAssignmentResult:
    status: str
    changed: bool = False
    folder_id: Optional[str] = None
    folder_name: Optional[str] = None
    evaluations: Optional[int] = None
    detail: str = ""
    presets_created: int = 0


####################
# Default folders (once per user)
####################

_INIT_LOCKS: dict[str, asyncio.Lock] = {}


def _presets_initialized(info: Optional[dict]) -> bool:
    if not isinstance(info, dict):
        return False
    marker = info.get(USER_INFO_KEY)
    return isinstance(marker, dict) and bool(marker.get("presets_initialized_at"))


def presets_for(admin: bool) -> list[dict]:
    """The preset folders a user gets: all of them for an admin, the everyday ones otherwise."""
    return [preset for preset in DEFAULT_FOLDER_PRESETS if admin or not preset.get("admin_only")]


def preset_folder_meta(preset: dict) -> dict:
    return {
        "description": preset["description"],
        "auto_assignment": {"preset": preset["key"], "version": PRESETS_VERSION},
    }


async def ensure_default_folders(user_id: str, deps: FolderAssignmentDeps) -> int:
    """Create the preset folders once for a user who has none. Returns how
    many folders were created. Safe to call concurrently and repeatedly."""
    if _presets_initialized(deps.get_user_info(user_id)):
        return 0

    lock = _INIT_LOCKS.setdefault(user_id, asyncio.Lock())
    async with lock:
        if _presets_initialized(deps.get_user_info(user_id)):
            return 0

        created = 0
        if not (deps.get_folders(user_id) or []):
            existing = set()
            for preset in presets_for(bool(deps.is_admin(user_id))):
                key = preset["name"].casefold()
                if key in existing:
                    continue
                folder = deps.insert_folder(
                    user_id, preset["name"], preset_folder_meta(preset)
                )
                if folder is not None:
                    created += 1
                    existing.add(key)

        deps.patch_user_info(
            user_id,
            {
                USER_INFO_KEY: {
                    "presets_initialized_at": int(time.time()),
                    "presets_created": created,
                    "version": PRESETS_VERSION,
                }
            },
        )
        return created


####################
# Orchestration
####################


async def assign_chat_folder(
    *,
    chat_id: str,
    user_id: str,
    model_id: str,
    messages: list[dict],
    user_message_count: int,
    message_id: Optional[str],
    title: Optional[str],
    deps: FolderAssignmentDeps,
    require_external_task_model: bool = False,
    retry_failed: bool = False,
    on_import: bool = False,
) -> FolderAssignmentResult:
    """Evaluate one chat at one milestone (or, ``on_import``, right after a
    Hermes session import). Never raises for model problems;
    every failure path records the attempt and leaves the chat where it is.
    Failed attempts do not consume the three valid-classification evaluations."""
    if not deps.enabled:
        return FolderAssignmentResult("disabled")

    chat = deps.get_chat(chat_id, user_id)
    if chat is None:
        return FolderAssignmentResult("missing")

    meta = _get(chat, "meta")
    current_folder_id = _get(chat, "folder_id")
    if not can_auto_assign_folder(current_folder_id, meta, user_message_count, message_id,
                                  retry_failed=retry_failed, on_import=on_import):
        return FolderAssignmentResult("ineligible")
    if message_id and not is_message_on_current_branch(
        (_get(chat, "chat") or {}).get("history"), message_id
    ):
        return FolderAssignmentResult("ineligible")

    presets_created = 0
    if not on_import:  # an import only ever uses the folders the person has
        try:
            presets_created = await ensure_default_folders(user_id, deps)
        except Exception as e:
            log.warning(f"folder auto assignment: preset initialisation failed: {e}")

    evaluations = get_evaluation_count(meta) + 1
    # A recovery or an import writes only if nobody evaluated the chat meanwhile.
    guarded = {"expected_evaluations": get_evaluation_count(meta)} if retry_failed or on_import else {}
    if retry_failed:
        guarded["retry_failed"] = True
    if on_import:
        guarded["on_import"] = True

    def record(
        status: str, choice: Optional[dict] = None, *, apply: bool = False, detail: str = ""
    ) -> FolderAssignmentResult:
        updated = deps.commit_assignment(
            chat_id,
            user_id,
            choice["id"] if choice else None,
            apply_folder=apply,
            evaluations=evaluations,
            last_user_message_count=user_message_count,
            last_message_id=message_id,
            last_status=status,
            **guarded,
        )
        if updated is None:
            return FolderAssignmentResult(
                "skipped_manual", evaluations=evaluations, detail=status
            )
        return FolderAssignmentResult(
            status,
            changed=apply,
            folder_id=choice["id"] if choice else None,
            folder_name=choice["name"] if choice else None,
            evaluations=evaluations,
            detail=detail,
            presets_created=presets_created,
        )

    candidates = build_folder_candidates(deps.get_folders(user_id))
    if not candidates:
        # An import leaves no trace: the next import may sort it once there are folders.
        return FolderAssignmentResult("no_candidates") if on_import else record("no_candidates")

    payload = {
        "model": model_id,
        "messages": messages,
        "chat_id": chat_id,
        "title": str(title or ""),
        "folders": [
            {"name": candidate["name"], "description": candidate["description"]}
            for candidate in candidates
        ],
    }
    if require_external_task_model:
        payload["require_external_task_model"] = True

    try:
        res = await asyncio.wait_for(deps.call_model(payload), timeout=deps.timeout)
    except asyncio.TimeoutError:
        return record("timeout")
    except Exception as e:
        return record("error", detail=str(e)[:200])

    text = parse_completion_text(res)
    choice = parse_folder_choice(text, candidates)
    if choice is None:
        status = "empty" if not text else ("no_match" if is_explicit_no_folder(text) else "invalid")
        return record(status, detail=text[:120])

    if choice["id"] == current_folder_id:
        return record("unchanged", choice)

    # Re-validate right before writing: the folder may have been deleted or
    # nested while the model was thinking, and it must belong to this user.
    folder = deps.get_folder(choice["id"], user_id)
    if folder is None or _get(folder, "parent_id"):
        return record("candidate_gone", detail=choice["name"])

    if deps.max_item_count > 0:
        if deps.count_folder_chats(choice["id"], user_id) >= deps.max_item_count:
            return record("folder_full", detail=choice["name"])

    return record("assigned", choice, apply=True)
