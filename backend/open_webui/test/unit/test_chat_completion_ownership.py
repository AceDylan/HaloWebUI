"""/api/chat/completions only answers into the caller's own chat (or a temporary one)."""

import ast
import asyncio
import pathlib
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, status


def _chat_completion(owners: dict, reached: list):
    path = pathlib.Path(__file__).resolve().parents[2] / "main.py"
    tree = ast.parse(path.read_text())
    node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "chat_completion")
    node.decorator_list = []

    async def body():
        reached.append("body")
        raise RuntimeError("stop after the check")

    namespace = {
        "Chats": SimpleNamespace(get_chat_owner_id=lambda chat_id: owners.get(chat_id)),
        "HTTPException": HTTPException,
        "status": status,
        "log": SimpleNamespace(warning=lambda *a, **k: None),
        "get_verified_user": None,
        "Depends": lambda x: None,
        "Request": object,
    }
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), "exec"), namespace)
    return namespace["chat_completion"], body


def _call(chat_id, user_id="u1", role="user"):
    reached = []
    owners = {"mine": "u1", "theirs": "u2"}
    fn, body = _chat_completion(owners, reached)
    request = SimpleNamespace(body=body)
    user = SimpleNamespace(id=user_id, role=role)
    form = {"model": "m", "messages": []}
    if chat_id is not None:
        form["chat_id"] = chat_id
    try:
        asyncio.run(fn(request, form, user))
    except HTTPException as e:
        return e.status_code, reached
    except RuntimeError:
        pass
    return None, reached


@pytest.mark.parametrize("chat_id", ["theirs", "no-such-chat", "20261201_124211_38fd0830"])
def test_someone_elses_or_an_unknown_chat_is_refused_before_anything_runs(chat_id):
    assert _call(chat_id) == (404, [])
    # an administrator does not get to answer into another user's chat either
    assert _call(chat_id, role="admin") == (404, [])


@pytest.mark.parametrize("chat_id", ["mine", "local", "local:3f2c", None])
def test_own_temporary_and_chatless_requests_go_through(chat_id):
    code, reached = _call(chat_id)
    assert code is None and reached == ["body"]


def test_a_lookalike_of_the_temporary_id_is_checked():
    assert _call("localhost-chat") == (404, [])
