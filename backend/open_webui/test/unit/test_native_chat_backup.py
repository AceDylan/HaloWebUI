"""Settings backup and import endpoints over an isolated SQLite DB, with real persistence."""
from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4
import asyncio

import pytest
from fastapi import HTTPException

from open_webui.internal.db import get_db
from open_webui.models.bookmarks import MessageBookmarks
from open_webui.models.chats import Chat, ChatForm, Chats
from open_webui.routers.chats import ChatBatchImportForm, export_chat_backup, import_chats_batch
from open_webui.models.tags import Tag
from open_webui.tasks import chat_tasks


def owner():
    return SimpleNamespace(id=str(uuid4()), role="user")


def seed(user, name="源", when=123):
    mid = str(uuid4())
    row = Chats.insert_new_chat(user.id, ChatForm(chat={"title": name, "history": {
        "currentId": mid, "messages": {mid: {"id": mid, "role": "assistant", "content": name}}
    }}))
    with get_db() as db:
        source = db.get(Chat, row.id)
        source.created_at, source.updated_at, source.archived = when, when+1, True
        db.commit()
    MessageBookmarks.get_or_create(user.id, row.id, mid, "assistant", name)
    return row.id, mid


def restore(user, items, **options):
    perm = options.pop("delete_permission", True)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(
        USER_PERMISSIONS={"chat": {"delete": perm}}))))
    return asyncio.run(import_chats_batch(
        ChatBatchImportForm(items=items, mode=options.pop("mode", "replace"), **options), user=user, request=request))


def test_round_trip_native_order_archive_and_exact_kept_message():
    user = owner()
    first, fm = seed(user, "旧", 100)
    second, sm = seed(user, "新", 130)
    backup = export_chat_backup(user)
    assert backup["version"] == 1
    assert restore(user, backup["chats"]).imported == 2
    actual = Chats.get_chats_by_user_id(user.id)
    assert [(r.id, r.archived, r.created_at, r.updated_at) for r in actual] == [
        (second, True, 130, 131), (first, True, 100, 101)]
    assert {(m.chat_id,m.message_id) for m in MessageBookmarks.get_list(user.id)} == {(first, fm),(second, sm)}


@pytest.mark.parametrize("items", [[], [{"chat":{"other":"not a chat"}}],
                                    [{"chat":{"history":{"messages":{"x":"broken"}}}}]])
def test_replace_invalid_keeps_original_rows_and_marks(items):
    user = owner()
    cid, mid = seed(user)
    with pytest.raises(HTTPException) as exc:
        restore(user, items)
    assert exc.value.status_code == 422
    assert Chats.get_chat_by_id(cid).user_id == user.id
    assert MessageBookmarks.get_list(user.id)[0].message_id == mid


def test_mixed_confirmation_and_inflight_refusal_leave_live_chat_untouched():
    user = owner()
    cid, mid = seed(user)
    backup = export_chat_backup(user)["chats"]
    with pytest.raises(HTTPException) as exc:
        restore(user, backup, skipped_count=1)
    assert exc.value.status_code == 422
    chat_tasks[cid] = ["fake-active"]
    try:
        with pytest.raises(HTTPException) as exc:
            restore(user, backup, skipped_count=1, allow_partial=True)
        assert exc.value.status_code == 409
    finally:
        chat_tasks.pop(cid)
    assert Chats.get_chat_by_id(cid).user_id == user.id
    assert MessageBookmarks.get_list(user.id)[0].message_id == mid
    assert restore(user, backup, skipped_count=1, allow_partial=True).imported == 1


def test_cross_account_or_merge_rekeys_chat_messages_and_kept_replies():
    source, dest = owner(), owner()
    cid, mid = seed(source)
    backup = export_chat_backup(source)["chats"]
    assert restore(dest, backup).imported == 1
    copy = Chats.get_chats_by_user_id(dest.id)[0]
    mark = MessageBookmarks.get_list(dest.id)[0]
    assert copy.id != cid and mark.chat_id == copy.id
    assert mark.message_id == copy.chat["history"]["currentId"] != mid
    assert mark.message_id in copy.chat["history"]["messages"]
    assert Chats.get_chat_by_id(cid).user_id == source.id
    assert MessageBookmarks.get_list(source.id)[0].message_id == mid
    assert restore(source, backup, mode="merge").imported == 1
    assert len({m.message_id for m in MessageBookmarks.get_list(source.id)}) == 2


def test_corrupt_bookmark_and_duplicate_native_id_abort_atomically():
    user = owner()
    cid, mid = seed(user)
    original = export_chat_backup(user)["chats"]
    damaged = deepcopy(original)
    damaged[0]["restore"]["bookmarks"][0]["message_id"] = "missing"
    for candidate in (damaged, original + original):
        with pytest.raises(HTTPException) as exc:
            restore(user, candidate)
        assert exc.value.status_code == 422
        assert MessageBookmarks.get_list(user.id)[0].message_id == mid
        assert Chats.get_chat_by_id(cid).user_id == user.id


def test_folder_export_cannot_replace_account():
    user = owner()
    cid, mid = seed(user)
    with pytest.raises(HTTPException) as exc:
        restore(user, export_chat_backup(user)["chats"], source_scope="folder")
    assert exc.value.status_code == 422 and Chats.get_chat_by_id(cid).user_id == user.id


def test_existing_reused_message_id_in_two_chats_still_restores_each_bookmark():
    user = owner()
    aid, mid = seed(user, "first")
    b = Chats.insert_new_chat(user.id, ChatForm(chat={"title":"copy", "history":{
        "currentId":mid, "messages":{mid:{"role":"assistant","content":"second"}}}}))
    MessageBookmarks.get_or_create(user.id, b.id, mid, "assistant", "second")
    assert restore(user, export_chat_backup(user)["chats"]).imported == 2
    restored = MessageBookmarks.get_list(user.id)
    assert {m.chat_id for m in restored} == {aid, b.id}
    assert len({m.message_id for m in restored}) == 2
    for mark in restored:
        assert mark.message_id in Chats.get_chat_by_id(mark.chat_id).chat["history"]["messages"]


def test_replace_honors_delete_permission_but_merge_remains_available():
    user = owner()
    cid, _ = seed(user)
    items = export_chat_backup(user)["chats"]
    with pytest.raises(HTTPException) as exc:
        restore(user, items, delete_permission=False)
    assert exc.value.status_code == 403 and Chats.get_chat_by_id(cid)
    assert restore(user, items, mode="merge", delete_permission=False).imported == 1


def test_a_reply_stub_without_a_role_and_the_names_of_tags_survive_a_restore():
    user = owner()
    cid, mid = seed(user)
    with get_db() as db:
        row = db.get(Chat, cid)
        chat = deepcopy(row.chat)
        chat["history"]["messages"]["stub"] = {"content": "late", "done": True, "timestamp": None}
        row.chat, row.meta = chat, {"tags": ["api_网关"]}
        db.add(Tag(id="api_网关", name="API 网关", user_id=user.id))
        db.add(Tag(id="unused", name="Unused", user_id=user.id))
        db.commit()
    assert restore(user, export_chat_backup(user)["chats"]).imported == 1
    assert set(Chats.get_chat_by_id(cid).chat["history"]["messages"]) == {mid, "stub"}
    with get_db() as db:
        assert [t.name for t in db.query(Tag).filter_by(user_id=user.id)] == ["API 网关"]
