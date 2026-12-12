"""Which `event` objects an upstream model stream may push to the browser.

An OpenAI-compatible upstream (or any relay in front of it) can put an
``"event": {...}`` object into a streamed chunk, and the stream handler forwards it
to the user's open tabs as a chat event. The browser acts on some event types
(submit a prompt, ask for confirmation, replace the message ...), so a hostile or
compromised upstream must not be able to pick the type. Only display-only types
are relayed; everything else is dropped.
"""

from typing import Any, Optional

# Event types that only change what is shown, never what the browser does.
UPSTREAM_STREAM_EVENT_TYPES = frozenset({"status", "source", "citation", "notification"})


def upstream_stream_event(chunk: Any) -> Optional[dict]:
    """Return the chunk's `event` if an upstream may relay it to the browser, else None."""
    if not isinstance(chunk, dict):
        return None
    event = chunk.get("event")
    if not isinstance(event, dict):
        return None
    event_type = event.get("type")
    if not isinstance(event_type, str) or event_type not in UPSTREAM_STREAM_EVENT_TYPES:
        return None
    data = event.get("data", {})
    if not isinstance(data, dict):
        return None
    return {"type": event_type, "data": data}
