# tasks.py
import asyncio
import time
from typing import Any, Dict
from uuid import uuid4

# A dictionary to keep track of active tasks
tasks: Dict[str, asyncio.Task] = {}
chat_tasks = {}
task_metadata: Dict[str, dict[str, Any]] = {}


def cleanup_task(task_id: str, id=None):
    """
    Remove a completed or canceled task from the global `tasks` dictionary.
    """
    tasks.pop(task_id, None)  # Remove the task if it exists
    task_metadata.pop(task_id, None)

    # If an ID is provided, remove the task from the chat_tasks dictionary
    if id and task_id in chat_tasks.get(id, []):
        chat_tasks[id].remove(task_id)
        if not chat_tasks[id]:  # If no tasks left for this ID, remove the entry
            chat_tasks.pop(id, None)


def create_task(
    coroutine,
    id=None,
    *,
    blocks_completion: bool = True,
    owner_id=None,
    message_id=None,
    kind=None,
    stop_on_shutdown: bool = False,
    remote_stop=None,
):
    """
    Create a new asyncio task and add it to the global task dictionary.
    `owner_id` is the user whose request it serves (see task_owner_id).
    `kind` says what runs (None: a chat reply; "image", "hermes", "answer", "discuss",
    "dispatch"), so 运行中 can list the chats replying right now (utils/work_activity.py).
    `stop_on_shutdown`: cancelled by stop_tasks_for_shutdown while the app can still
    save what it produced (an ordinary streamed reply).
    """
    task_id = str(uuid4())  # Generate a unique ID for the task
    task = asyncio.create_task(coroutine)  # Create the task

    # Add a done callback for cleanup
    task.add_done_callback(lambda t: cleanup_task(task_id, id))
    tasks[task_id] = task
    task_metadata[task_id] = {
        "chat_id": id,
        "blocks_completion": blocks_completion,
        "owner_id": owner_id,
        "message_id": message_id,
        "kind": kind,
        "started_at": time.time(),
        "stop_on_shutdown": stop_on_shutdown,
        "remote_stop": remote_stop,
    }

    # If an ID is provided, associate the task with that ID
    if chat_tasks.get(id):
        chat_tasks[id].append(task_id)
    else:
        chat_tasks[id] = [task_id]

    return task_id, task


def set_current_task_blocks_completion(blocks_completion: bool) -> bool:
    """
    Update the current asyncio task metadata so chat UIs can distinguish
    between "assistant is still generating" and "assistant finished, but
    background post-processing is still running".
    """
    current_task = asyncio.current_task()
    if current_task is None:
        return False

    for task_id, task in tasks.items():
        if task is current_task:
            metadata = task_metadata.setdefault(task_id, {})
            metadata["blocks_completion"] = blocks_completion
            return True

    return False


def get_task(task_id: str):
    """
    Retrieve a task by its task ID.
    """
    return tasks.get(task_id)


def hermes_task_for_message(user_id, chat_id, message_id):
    """A single local cancellation handle bound to this exact Hermes reply, never its successor."""
    if not message_id:
        return None
    matches = [
        tid for tid in chat_tasks.get(chat_id, ())
        if (meta := task_metadata.get(tid)) and meta.get("kind") == "hermes"
        and meta.get("owner_id") == user_id and meta.get("chat_id") == chat_id
        and meta.get("message_id") == message_id and meta.get("blocks_completion", True)
    ]
    return matches[0] if len(matches) == 1 else None


def list_tasks():
    """
    List all currently active task IDs.
    """
    return list(tasks.keys())


def task_owner_id(task_id: str):
    """The user a task works for: recorded at creation, else its chat's owner.
    None when neither is known (a temporary chat's task created without one)."""
    metadata = task_metadata.get(task_id) or {}
    if metadata.get("owner_id"):
        return metadata["owner_id"]
    chat_id = metadata.get("chat_id")
    if not chat_id or chat_id == "local":
        return None
    from open_webui.models.chats import Chats

    chat = Chats.get_chat_by_id(chat_id)
    return chat.user_id if chat is not None else None


def list_task_ids_by_chat_id(id, *, blocks_completion_only: bool = False):
    """
    List all tasks associated with a specific ID.
    """
    task_ids = list(chat_tasks.get(id, []))
    if not blocks_completion_only:
        return task_ids

    return [
        task_id
        for task_id in task_ids
        if task_metadata.get(task_id, {}).get("blocks_completion", True)
    ]


async def stop_task(task_id: str):
    """
    Cancel a running task and remove it from the global task list.

    ``status`` is True once the task is really over, however it took the cancel: a streamed
    reply saves what it wrote and returns instead of raising CancelledError, which used to be
    reported as "Failed to stop" (callers only act on a confirmed stop).
    """
    task = tasks.get(task_id)
    if not task:
        raise ValueError(f"Task with ID {task_id} not found.")

    # A remote execution outlives its streaming coroutine. Only its own
    # handle may confirm its stop; keep the local worker alive on uncertainty.
    remote_stop = (task_metadata.get(task_id) or {}).get("remote_stop")
    if remote_stop is not None:
        outcome = await remote_stop()
        # Legacy chat clients use status=True to write "stopped by user".
        # Natural completion must be delivered by the worker, not overwritten.
        return {"status": outcome == "stopped", "outcome": outcome}

    task.cancel()  # Request task cancellation
    await asyncio.wait({task})  # its own errors stay in the task; ours (a dropped request) propagate
    tasks.pop(task_id, None)  # Remove it from the dictionary
    return {"status": True, "message": f"Task {task_id} successfully stopped."}


async def stop_tasks_for_shutdown(timeout: float = 8.0) -> int:
    """Cancel the tasks created with ``stop_on_shutdown`` and wait up to ``timeout``
    seconds for them to save their state. Called from the app's shutdown, after the
    shutdown flag is set (utils/hermes_agent.begin_shutdown), so a task can tell this
    from a person pressing stop. Returns how many were still running."""
    running = [
        task
        for task_id, task in list(tasks.items())
        if (task_metadata.get(task_id) or {}).get("stop_on_shutdown") and not task.done()
    ]
    for task in running:
        task.cancel()
    if running:
        await asyncio.wait(running, timeout=timeout)
    return len(running)
