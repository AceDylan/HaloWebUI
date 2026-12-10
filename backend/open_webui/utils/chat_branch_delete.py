"""Remove a confirmed part of the current stored chat: a message with everything after it
(``branch``), or one question with its answers (``turn``). A turn's follow-ups move up to the
message before it; they are questions, so no answer ever lands under a different question."""
from copy import deepcopy


class BranchChanged(ValueError):
    pass


def remove_chat_branch(chat, root, expected, scope="branch", generating=False):
    history = chat.get("history", {})
    rows = history.get("messages", {})
    if root not in rows:
        raise BranchChanged("这段对话已经改变，请刷新后重新确认。")
    by_parent = {}
    for key, row in rows.items():
        by_parent.setdefault(row.get("parentId"), []).append(key)
    if scope == "turn":
        answers = by_parent.get(root, [])
        if rows[root].get("role") != "user" or any(rows[key].get("role") != "assistant" for key in answers):
            raise BranchChanged("这一轮已经改变，请刷新后重新确认。")
        cut, stack = {root, *answers}, []
    else:
        cut, stack = set(), [root]
    while stack:
        key = stack.pop()
        if key in cut:
            continue
        cut.add(key)
        stack.extend(by_parent.get(key, []))
    for key in cut:
        # A new reply is stored without ``done`` until it ends; while this chat generates, it would be
        # written back under a question that is gone.
        done = rows[key].get("done")
        if rows[key].get("role") == "assistant" and (done is False or (generating and done is not True)):
            raise BranchChanged("分支中有正在生成的回复，请先停止或等待结束。")
    if cut != set(expected) or len(cut) != len(expected):
        raise BranchChanged("分支中的消息已改变，请刷新后重新确认，未删除任何消息。")

    updated = deepcopy(chat)
    updated.pop("messages", None)  # legacy view; history is authoritative
    out = updated["history"]["messages"]
    parent = rows[root].get("parentId")
    # What follows a removed turn takes its place (a whole branch leaves nothing behind it).
    kept = [key for key in rows if key not in cut and rows[key].get("parentId") in cut]
    for key in cut:
        del out[key]
    for key in kept:
        out[key]["parentId"] = parent
    for key, row in out.items():
        if isinstance(row.get("childrenIds"), list):
            children = []
            for child in row["childrenIds"]:
                children.extend(kept if child == root else [child])
            row["childrenIds"] = [child for child in children if child not in cut]
    current = history.get("currentId")
    if current not in out:
        roots = [key for key, row in out.items() if row.get("parentId") is None]
        current = parent if parent in out else (roots[-1] if roots else None)
        visited = set()
        while current is not None and current not in visited:
            visited.add(current)
            children = [key for key in (out[current].get("childrenIds") or [])
                        if key in out and out[key].get("parentId") == current and key not in visited]
            if not children:
                break
            current = children[-1]
    updated["history"]["currentId"] = current
    return updated, cut
