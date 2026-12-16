"""Release what a streamed upstream reply holds when its body is read directly.

The provider routes (routers/openai.py and the like) hand closing the aiohttp response
and session to the StreamingResponse's BackgroundTask, which only runs when the response
is served. Code that reads ``body_iterator`` itself (精答/讨论台, HaloClaw) never ran it
and left the session to the garbage collector ("Unclosed client session")."""

from __future__ import annotations

import logging
from typing import Any

from open_webui.env import GLOBAL_LOG_LEVEL, SRC_LOG_LEVELS

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", GLOBAL_LOG_LEVEL))


async def release_upstream_stream(response: Any, body: Any = None) -> None:
    """Close what a streamed completion read outside of a served response still holds:
    the body iterator (its own generators stop now) and the response's BackgroundTask
    (the provider route's aiohttp response and session), run once. Failures are only
    logged; a cancellation is not swallowed, but the BackgroundTask still runs first."""
    try:
        aclose = getattr(body, "aclose", None)
        if aclose is not None:
            try:
                await aclose()
            except Exception as e:  # best effort, never mask the cause
                log.debug("upstream stream close failed: %s", e)
    finally:
        background = getattr(response, "background", None)
        if background is not None:
            response.background = None
            try:
                await background()
            except Exception as e:
                log.debug("upstream stream release failed: %s", e)
