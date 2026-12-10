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
