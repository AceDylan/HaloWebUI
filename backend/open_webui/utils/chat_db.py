"""Chat writes off the event loop.

Rewriting a chat row means reading and writing its whole JSON (hundreds of KB for a
long chat with tool output): done on the event loop it stalled every stream and
request meanwhile. These run on a small pool of their own, so a burst of them neither
waits behind nor starves the default thread pool (8 threads, also used by file
processing and sync endpoints). Correctness against other writers of the same chat
comes from models.chats.chat_write_lock; callers await the write, so their own writes
still land in the order they make them.
"""

import asyncio
import contextvars
import functools
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

CHAT_DB_WORKERS = 4

_executor = ThreadPoolExecutor(max_workers=CHAT_DB_WORKERS, thread_name_prefix="chat-db")


async def run_chat_db(fn: Callable[..., Any], *args, **kwargs) -> Any:
    """``fn(*args, **kwargs)`` on the chat-write pool (context variables carried over)."""
    loop = asyncio.get_running_loop()
    context = contextvars.copy_context()
    return await loop.run_in_executor(
        _executor, functools.partial(context.run, fn, *args, **kwargs)
    )
