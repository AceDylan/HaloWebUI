"""Remove only a confirmed subtree from the current stored chat, never splice turns."""
from copy import deepcopy


class BranchChanged(ValueError):
    pass


def remove_chat_branch(chat, root, expected):
    history = chat.get("history", {})
    rows = history.get("messages", {})
    if root not in rows:
        raise BranchChanged("这段对话已经改变，请刷新后重新确认。")
    by_parent = {}
    for key, row in rows.items():
        by_parent.setdefault(row.get("parentId"), []).append(key)
    cut, stack = set(), [root]
    while stack:
        key = stack.pop()
        if key in cut:
            continue
        cut.add(key)
        if rows[key].get("role") == "assistant" and rows[key].get("done") is False:
            raise BranchChanged("分支中有正在生成的回复，请先停止或等待结束。")
        stack.extend(by_parent.get(key, []))
    if cut != set(expected) or len(cut) != len(expected):
        raise BranchChanged("分支中的消息已改变，请刷新后重新确认，未删除任何消息。")

    updated = deepcopy(chat)
    updated.pop("messages", None)  # legacy view; history is authoritative
    out = updated["history"]["messages"]
    for key in cut:
        del out[key]
    for row in out.values():
        if isinstance(row.get("childrenIds"), list):
            row["childrenIds"] = [key for key in row["childrenIds"] if key not in cut]
    current = history.get("currentId")
    if current not in out:
        parent = rows[root].get("parentId")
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
