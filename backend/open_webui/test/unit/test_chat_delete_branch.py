import copy

import pytest
from open_webui.utils.chat_branch_delete import BranchChanged, remove_chat_branch


def chat():
    return {"history": {"currentId": "a2", "messages": {
        "q1": {"id": "q1", "role": "user", "parentId": None, "childrenIds": ["a1", "alt"]},
        "a1": {"id": "a1", "parentId": "q1", "role": "assistant", "childrenIds": ["q2"]},
        "q2": {"id": "q2", "parentId": "a1", "role": "user", "childrenIds": ["a2"]},
        "a2": {"id": "a2", "parentId": "q2", "role": "assistant", "childrenIds": []},
        "alt": {"id": "alt", "parentId": "q1", "role": "assistant", "content": "alternative", "childrenIds": []}
    }}, "title": "keep"}


def test_confirmed_subtree_keeps_siblings_and_parent_links_and_does_not_modify_the_input():
    old = chat()
    new, removed = remove_chat_branch(old, "a1", ["q2", "a2", "a1"])
    assert removed == {"a1", "q2", "a2"}
    assert new["title"] == old["title"]
    assert new["history"]["currentId"] == "alt"
    assert new["history"]["messages"]["q1"]["childrenIds"] == ["alt"]
    assert new["history"]["messages"]["alt"]["parentId"] == "q1"
    assert old == chat()


def test_unrelated_sibling_or_root_deletion_does_not_jump_or_orphan_anything():
    old = chat()
    new, _ = remove_chat_branch(old, "alt", ["alt"])
    assert new["history"]["currentId"] == "a2"
    old["history"]["messages"]["another"] = {"parentId": None}
    keep, _ = remove_chat_branch(old, "q1", ["q1", "a1", "q2", "a2", "alt"])
    assert keep["history"] == {"messages": {"another": {"parentId": None}}, "currentId": "another"}
    new, _ = remove_chat_branch(keep, "another", ["another"])
    assert new["history"] == {"currentId": None, "messages": {}}


@pytest.mark.parametrize("mode", ["new-child", "running", "stale-target"])
def test_never_delete_more_than_preview_or_interrupt_a_live_reply(mode):
    old = chat()
    if mode == "new-child":
        old["history"]["messages"]["new"] = {"parentId": "a1"}
    if mode == "running":
        old["history"]["messages"]["a2"]["done"] = False
    before = copy.deepcopy(old)
    with pytest.raises(BranchChanged):
        remove_chat_branch(old, "missing" if mode == "stale-target" else "a1", ["a1","a2","q2"])
    assert old == before


def test_one_turn_goes_and_the_questions_after_it_move_up():
    old = chat()
    new, removed = remove_chat_branch(old, "q1", ["q1", "a1", "alt"], "turn")
    assert removed == {"q1", "a1", "alt"}
    rows = new["history"]["messages"]
    assert list(rows) == ["q2", "a2"]
    assert rows["q2"]["parentId"] is None and rows["a2"]["parentId"] == "q2"
    assert new["history"]["currentId"] == "a2"
    assert old == chat()


def test_a_turn_in_the_middle_keeps_its_place_among_the_siblings():
    old = chat()
    rows = old["history"]["messages"]
    rows["a1"]["childrenIds"] = ["q2", "other"]
    rows["a2"]["childrenIds"] = ["q3"]
    rows["other"] = {"role": "user", "parentId": "a1", "childrenIds": []}
    rows["q3"] = {"role": "user", "parentId": "a2", "childrenIds": []}
    new, _ = remove_chat_branch(old, "q2", ["q2", "a2"], "turn")
    out = new["history"]["messages"]
    assert out["a1"]["childrenIds"] == ["q3", "other"] and out["q3"]["parentId"] == "a1"
    with pytest.raises(BranchChanged):  # only a question has a turn
        remove_chat_branch(old, "a1", ["a1", "q2"], "turn")


def test_a_reply_not_marked_done_is_kept_only_while_the_chat_generates():
    ids = ["q2", "a2"]
    with pytest.raises(BranchChanged):
        remove_chat_branch(chat(), "q2", ids, generating=True)
    assert remove_chat_branch(chat(), "q2", ids)[1] == set(ids)
