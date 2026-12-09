"""A folder works as a project: its instructions (分组指令), project memories and
knowledge ride along with every chat filed in it.

The person writes the instructions once on the folder (sidebar folder menu →
项目设置); each completion of a chat in that folder, or in a folder below it,
starts with them. Outer folders come first, so a sub-folder narrows its
parent's context instead of replacing it. They sit after the assistant's own
setting and before the person's personal system prompt
(`add_or_update_system_message` prepends, and the provider routers prepend the
assistant's setting afterwards).

The rest of the project lives in the folder's ``meta.project``:

- ``model``: the model a new chat started in the folder begins with (frontend).
- ``knowledge``: knowledge bases / files searched for every chat in the folder,
  the same way an assistant's knowledge is (``source: knowledge``).
- ``memories``: short notes kept for the project — written in the 项目设置
  dialog or by the model through the ``remember_for_project`` tool — read
  after the instructions.

Only the chat's `folder_id` column is read, never the chat JSON: this runs on
every completion and long chats are megabytes.
"""

import logging
import time
import uuid
from typing import Any, Optional

from open_webui.env import SRC_LOG_LEVELS
from open_webui.internal.db import get_db
from open_webui.models.chats import Chat
from open_webui.models.folders import Folder, Folders
from open_webui.utils.misc import add_or_update_system_message
from open_webui.utils.task import prompt_variables_template

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

# Folders nest a few levels at most; the cap only guards a parent cycle.
MAX_FOLDER_DEPTH = 8
MAX_INSTRUCTIONS_CHARS = 20_000
MAX_PROJECT_MEMORIES = 50
MAX_MEMORY_CHARS = 1_000
MAX_PROJECT_KNOWLEDGE = 10
MEMORIES_HEADING = "项目记忆（之前在这个项目的对话里记下的约定和事实）："


def project_of(meta: Any) -> dict:
    project = (meta or {}).get("project") if isinstance(meta, dict) else None
    return project if isinstance(project, dict) else {}


def folder_id_for_chat(chat_id: Optional[str], user_id: str) -> Optional[str]:
    if not chat_id or not user_id or chat_id.startswith("local:"):
        return None
    try:
        with get_db() as db:
            return (
                db.query(Chat.folder_id)
                .filter(Chat.id == chat_id, Chat.user_id == user_id)
                .scalar()
            )
    except Exception as e:
        log.warning(f"folder lookup failed for chat {chat_id}: {e}")
        return None


def _folder_chain(chat_id: Optional[str], user_id: str) -> list[tuple[str, dict]]:
    """(instructions, project) of the chat's folder and its parents, nearest first."""
    folder_id = folder_id_for_chat(chat_id, user_id)
    chain: list[tuple[str, dict]] = []
    if not folder_id:
        return chain
    try:
        with get_db() as db:
            seen: set[str] = set()
            while folder_id and folder_id not in seen and len(seen) < MAX_FOLDER_DEPTH:
                seen.add(folder_id)
                row = (
                    db.query(Folder.parent_id, Folder.system_prompt, Folder.meta)
                    .filter(Folder.id == folder_id, Folder.user_id == user_id)
                    .first()
                )
                if row is None:
                    break
                chain.append(((row.system_prompt or "").strip(), project_of(row.meta)))
                folder_id = row.parent_id
    except Exception as e:
        log.warning(f"folder chain lookup failed for chat {chat_id}: {e}")
        return []
    return chain


def folder_instructions_for_chat(chat_id: Optional[str], user_id: str) -> Optional[str]:
    chain = list(reversed(_folder_chain(chat_id, user_id)))  # outer folders first
    parts = [instructions for instructions, _ in chain if instructions]
    memories = [
        str(memory.get("content") or "").strip()
        for _, project in chain
        for memory in (project.get("memories") or [])
        if isinstance(memory, dict) and str(memory.get("content") or "").strip()
    ]
    if memories:
        parts.append(MEMORIES_HEADING + "\n" + "\n".join(f"- {m}" for m in memories))
    if not parts:
        return None
    return "\n\n".join(parts)[:MAX_INSTRUCTIONS_CHARS]


def folder_knowledge_for_chat(chat_id: Optional[str], user_id: str) -> list[dict]:
    """The project's knowledge items (nearest folder first, each once)."""
    items: list[dict] = []
    seen: set[str] = set()
    for _, project in _folder_chain(chat_id, user_id):
        for item in project.get("knowledge") or []:
            if not isinstance(item, dict) or not item.get("id") or item["id"] in seen:
                continue
            seen.add(item["id"])
            items.append(item)
    return items[:MAX_PROJECT_KNOWLEDGE]


def add_project_memory(folder_id: str, user_id: str, content: str) -> Optional[dict]:
    """Append a memory to the folder's project; the oldest goes once the cap is reached."""
    text = " ".join(str(content or "").split())[:MAX_MEMORY_CHARS]
    if not text:
        raise ValueError("memory content is empty")
    folder = Folders.get_folder_by_id_and_user_id(folder_id, user_id)
    if folder is None:
        return None
    project = dict(project_of(folder.meta))
    memories = [m for m in (project.get("memories") or []) if isinstance(m, dict)]
    memory = {"id": str(uuid.uuid4()), "content": text, "created_at": int(time.time())}
    project["memories"] = (memories + [memory])[-MAX_PROJECT_MEMORIES:]
    Folders.update_folder_project_by_id_and_user_id(folder_id, user_id, project)
    return memory


# inplace function: form_data is modified
def apply_folder_instructions_to_body(
    form_data: dict, metadata: Optional[dict], user_id: str
) -> dict:
    instructions = folder_instructions_for_chat((metadata or {}).get("chat_id"), user_id)
    if not instructions:
        return form_data

    variables = (metadata or {}).get("variables") or {}
    if variables:
        instructions = prompt_variables_template(instructions, variables)

    form_data["messages"] = add_or_update_system_message(
        instructions, form_data.get("messages") or []
    )
    return form_data
