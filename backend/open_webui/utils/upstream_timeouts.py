"""Timeouts for requests to model providers (chat, image, speech).

``AIOHTTP_CLIENT_TIMEOUT`` set: a total limit per request, as it always was.
Unset (the default): no total limit — a long answer may take as long as it takes —
but the connection must be made within ``AIOHTTP_CLIENT_TIMEOUT_CONNECT`` and the
provider may not go silent for longer than the read limit. Before, an unset
variable meant no timeout at all, so a provider that hung kept the chat "running"
until someone stopped it.
"""

from typing import Optional

import aiohttp
import httpx

from open_webui.env import (
    AIOHTTP_CLIENT_TIMEOUT,
    AIOHTTP_CLIENT_TIMEOUT_CONNECT,
    AIOHTTP_CLIENT_TIMEOUT_NON_STREAM_READ,
    AIOHTTP_CLIENT_TIMEOUT_SOCK_READ,
    IMAGE_GENERATION_READ_TIMEOUT,
)


def chat_client_timeout(stream: bool = True, *, read: Optional[float] = None) -> aiohttp.ClientTimeout:
    """aiohttp timeout for a chat completion (or another model request).

    ``stream``: the read limit is the longest silence between chunks; otherwise the
    time until the whole answer arrives. ``read`` overrides either."""
    if AIOHTTP_CLIENT_TIMEOUT is not None:
        return aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT)
    if read is None:
        read = AIOHTTP_CLIENT_TIMEOUT_SOCK_READ if stream else AIOHTTP_CLIENT_TIMEOUT_NON_STREAM_READ
    return aiohttp.ClientTimeout(
        total=None,
        connect=AIOHTTP_CLIENT_TIMEOUT_CONNECT,
        sock_connect=AIOHTTP_CLIENT_TIMEOUT_CONNECT,
        sock_read=read,
    )


def image_httpx_timeout() -> httpx.Timeout:
    """httpx timeout for an image generation / edit request."""
    if AIOHTTP_CLIENT_TIMEOUT is not None:
        return httpx.Timeout(float(AIOHTTP_CLIENT_TIMEOUT))
    return httpx.Timeout(
        connect=AIOHTTP_CLIENT_TIMEOUT_CONNECT,
        read=IMAGE_GENERATION_READ_TIMEOUT,
        write=IMAGE_GENERATION_READ_TIMEOUT,
        pool=AIOHTTP_CLIENT_TIMEOUT_CONNECT,
    )
