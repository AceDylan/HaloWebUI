"""Deleting a chat removes the files only it used, and nothing anything else still uses.

Most tests set the wait to 0 to check what counts as unused; the last ones check the
30-day wait itself."""

import uuid

import pytest

import open_webui.retrieval.vector.connector as connector
import open_webui.storage.provider as provider
from open_webui.internal.db import get_db
from open_webui.models.chats import Chat, ChatForm, Chats
from open_webui.models.files import FileForm, Files
from open_webui.models.folders import Folders
from open_webui.models.knowledge import KnowledgeForm, Knowledges
from open_webui.utils import chat_file_cleanup


class _Vectors:
    def __init__(self):
        self.deleted = []

    def has_collection(self, collection_name):
        return True

    def delete_collection(self, collection_name):
        self.deleted.append(collection_name)


class _Storage:
    def __init__(self):
        self.deleted = []

    def delete_file(self, path):
        self.deleted.append(path)


@pytest.fixture
def env(monkeypatch):
    vectors, storage, runs = _Vectors(), _Storage(), []
    monkeypatch.setattr(connector, "VECTOR_DB_CLIENT", vectors)
    monkeypatch.setattr(provider, "Storage", storage)

    def run_now(owners):
        runs.append(owners)
        return chat_file_cleanup._run(owners)

    monkeypatch.setattr(chat_file_cleanup, "schedule", run_now)
    monkeypatch.setattr(chat_file_cleanup, "CHAT_FILE_CLEANUP_GRACE_DAYS", 0)
    return vectors, storage, runs


def _user(label="u"):
    return f"chat-files-{label}-{uuid.uuid4().hex[:8]}"


def _file(user_id, *, access_control=None, path=None, meta=None):
    file_id = str(uuid.uuid4())
    Files.insert_new_file(user_id, FileForm(
        id=file_id, filename="a.png", path=path or f"/data/uploads/{file_id}_a.png",
        meta=meta or {"name": "a.png"}, access_control=access_control,
    ))
    return file_id


def _chat(user_id, *file_ids, archived=False, folder_id=None):
    messages = {
        "m1": {"id": "m1", "role": "user", "content": "look",
               "files": [{"type": "file", "id": f, "url": f"/api/v1/files/{f}"} for f in file_ids]},
    }
    chat = Chats.insert_new_chat(user_id, ChatForm(chat={
        "title": "t", "history": {"messages": messages, "currentId": "m1"},
    }, folder_id=folder_id))
    with get_db() as db:
        row = db.get(Chat, chat.id)
        row.archived = archived
        row.updated_at = 1_000  # saved long ago: only the full scan can see it
        db.commit()
    return chat.id


def _exists(file_id):
    return Files.get_file_by_id(file_id) is not None


def test_a_file_only_the_deleted_chat_used_goes_with_it(env):
    vectors, storage, _ = env
    user = _user()
    only, kept_elsewhere = _file(user), _file(user)
    chat = _chat(user, only, kept_elsewhere)
    _chat(user, kept_elsewhere, archived=True)  # an archived chat still uses it

    assert Chats.delete_chat_by_id_and_user_id(chat, user)

    assert not _exists(only)
    assert _exists(kept_elsewhere)
    assert vectors.deleted == [f"file-{only}"]
    assert storage.deleted == [f"/data/uploads/{only}_a.png"]


def test_files_kept_when_shared_owned_by_someone_else_or_in_a_knowledge_base(env):
    vectors, storage, _ = env
    user, other = _user(), _user("other")
    theirs = _file(other)
    shared = _file(user, access_control={"read": {"group_ids": ["g"], "user_ids": []}})
    in_kb = _file(user)
    kb_collection = _file(user, meta={"name": "a.png", "collection_name": "kb-123"})
    Knowledges.insert_new_knowledge(user, KnowledgeForm(
        name="kb", description="", data={"file_ids": [in_kb]},
    ))
    chat = _chat(user, theirs, shared, in_kb, kb_collection)

    assert Chats.delete_chat_by_id(chat)

    assert all(_exists(f) for f in (theirs, shared, in_kb, kb_collection))
    assert vectors.deleted == [] and storage.deleted == []


def test_another_accounts_chat_keeps_the_file(env):
    user, other = _user(), _user("other")
    fid = _file(user)
    chat = _chat(user, fid)
    _chat(other, fid)  # e.g. a clone of a shared chat

    assert Chats.delete_chat_by_id(chat)
    assert _exists(fid)


def test_the_shared_copy_goes_too_and_does_not_keep_the_file(env):
    user = _user()
    fid = _file(user)
    chat = _chat(user, fid)
    assert Chats.insert_shared_chat_by_chat_id(chat) is not None

    assert Chats.delete_chat_by_id(chat)
    assert not _exists(fid)


def test_a_file_another_file_record_points_at_is_kept(env):
    user = _user()
    video = _file(user)
    _file(user, meta={"name": "cover.png", "source_file_id": video})
    chat = _chat(user, video)

    assert Chats.delete_chat_by_id(chat)
    assert _exists(video)


def test_the_stored_file_stays_while_another_record_uses_its_path(env):
    _, storage, _ = env
    user = _user()
    path = f"/data/uploads/{uuid.uuid4()}_same.png"
    fid = _file(user, path=path)
    _file(_user("twin"), path=path)
    chat = _chat(user, fid)

    assert Chats.delete_chat_by_id(chat)
    assert not _exists(fid)
    assert storage.deleted == []


def test_delete_all_chats_and_folder_delete_clean_up(env):
    user = _user()
    a, b, c, untouched = _file(user), _file(user), _file(user), _file(user)
    folder = Folders.insert_new_folder(user, "f")
    _chat(user, c, folder_id=folder.id)
    assert Folders.delete_folder_by_id_and_user_id(folder.id, user)
    assert not _exists(c)

    _chat(user, a)
    _chat(user, b, archived=True)
    assert Chats.delete_chats_by_user_id(user)
    assert not _exists(a) and not _exists(b)
    # A file no deleted chat mentioned (an older leftover) is never touched.
    assert _exists(untouched)


def test_a_chat_saved_during_the_scan_keeps_the_file(env, monkeypatch):
    user = _user()
    fid = _file(user)
    chat = _chat(user, fid)
    real = chat_file_cleanup._still_referenced

    def scan_then_clone(db, ids):
        used = real(db, ids)
        # saved just now, after the full scan read the chat table
        Chats.insert_new_chat(user, ChatForm(chat={"title": "clone", "files": [{"id": fid}]}))
        return used

    monkeypatch.setattr(chat_file_cleanup, "_still_referenced", scan_then_clone)
    assert Chats.delete_chat_by_id(chat)
    assert _exists(fid)


def test_schedule_runs_in_the_background_and_joins_waiting_deletes(monkeypatch):
    import threading

    gate, seen = threading.Event(), []
    monkeypatch.setattr(chat_file_cleanup, "cleanup", lambda owners, now=None: seen.append(owners) or ["x"])
    blocker = chat_file_cleanup._executor.submit(gate.wait)  # keep the worker busy
    first = chat_file_cleanup.schedule({"u": {"a"}})
    second = chat_file_cleanup.schedule({"u": {"b"}, "v": {"c"}})
    assert first is second
    gate.set()
    blocker.result(timeout=10)
    assert first.result(timeout=10) == ["x"]
    assert seen == [{"u": {"a", "b"}, "v": {"c"}}]
    assert chat_file_cleanup.schedule({}) is None


def test_ids_in_reads_json_and_text():
    fid = str(uuid.uuid4())
    assert chat_file_cleanup.ids_in({"a": [f"/api/v1/files/{fid}/content"]}) == {fid}
    assert chat_file_cleanup.ids_in(f"x {fid.upper()} y") == {fid}
    assert chat_file_cleanup.ids_in(None) == set()


DAY = 86400


@pytest.fixture
def waiting(env, monkeypatch):
    monkeypatch.setattr(chat_file_cleanup, "CHAT_FILE_CLEANUP_GRACE_DAYS", 30)
    return env


def _due(file_id):
    return (Files.get_file_by_id(file_id).meta or {}).get(chat_file_cleanup.DUE_KEY)


def _sweep(days):
    import time

    return chat_file_cleanup.sweep(now=time.time() + days * DAY)


def test_deleting_a_chat_only_marks_its_files_and_the_sweep_removes_them_after_30_days(waiting):
    vectors, storage, _ = waiting
    user = _user()
    fid = _file(user)
    chat = _chat(user, fid)

    assert Chats.delete_chat_by_id_and_user_id(chat, user)
    assert _exists(fid) and _due(fid) is not None
    assert vectors.deleted == [] and storage.deleted == []

    assert _sweep(29) == []
    assert _exists(fid)

    assert _sweep(31) == [fid]
    assert not _exists(fid)
    assert vectors.deleted == [f"file-{fid}"]
    assert storage.deleted == [f"/data/uploads/{fid}_a.png"]


def test_a_chat_imported_back_keeps_its_files_and_their_mark_goes(waiting):
    user = _user()
    fid = _file(user)
    chat = _chat(user, fid)
    backup = Chats.get_chat_by_id(chat).chat  # what an export holds

    assert Chats.delete_chats_by_user_id(user)
    assert _due(fid) is not None
    Chats.insert_new_chat(user, ChatForm(chat=backup))  # imported back

    assert _sweep(31) == []
    assert _exists(fid) and _due(fid) is None
    # Deleting it again starts a new wait instead of removing it at once.
    assert Chats.delete_chats_by_user_id(user)
    assert _sweep(0) == [] and _exists(fid)
    assert _sweep(31) == [fid]


def test_a_marked_file_that_is_shared_meanwhile_loses_its_mark(waiting):
    user = _user()
    fid = _file(user)
    chat = _chat(user, fid)
    assert Chats.delete_chat_by_id(chat)
    Files.update_file_access_control_by_id(fid, {"read": {"group_ids": ["g"], "user_ids": []}})

    assert _sweep(31) == []
    assert _exists(fid) and _due(fid) is None


def test_files_a_chat_never_marked_are_left_alone_by_the_sweep(waiting):
    user = _user()
    leftover = _file(user)
    assert _sweep(365) == []
    assert _exists(leftover)
