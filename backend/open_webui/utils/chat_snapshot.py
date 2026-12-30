"""Merge a client's changes against its last server snapshot.

Unchanged fields never overwrite newer server state. Conflicting edits to the
same scalar keep the server value; independent messages/fields are merged.
"""

from copy import deepcopy

_MISSING = object()


def merge_chat_snapshot(current, incoming, base, key=""):
    if incoming == base:
        return deepcopy(current) if current is not _MISSING else _MISSING
    if current == base:
        return deepcopy(incoming) if incoming is not _MISSING else _MISSING
    if key == "selectionThreads" and isinstance(current, dict) and isinstance(incoming, dict):
        known = base.get("items") if isinstance(base, dict) else None
        return {**current, **incoming, "items": _merge_threads(current.get("items"), incoming.get("items"), known)}
    if isinstance(current, dict) and isinstance(incoming, dict):
        base = base if isinstance(base, dict) else {}
        result = deepcopy(current)
        for field in incoming.keys() | base.keys():
            value = merge_chat_snapshot(
                current.get(field, _MISSING),
                incoming.get(field, _MISSING),
                base.get(field, _MISSING),
                field,
            )
            if value is _MISSING:
                result.pop(field, None)
            else:
                result[field] = value
        return result
    if (
        key == "childrenIds"
        and isinstance(current, list)
        and isinstance(incoming, list)
    ):
        base = base if isinstance(base, list) else []
        # Preserve both concurrent branches, including deliberate removals.
        return list(
            dict.fromkeys(
                [item for item in current if item not in base or item in incoming]
                + [item for item in incoming if item not in base]
            )
        )
    if key == "files" and isinstance(current, list) and isinstance(incoming, list):

        def file_map(files):
            return {
                str(item.get("id") or item.get("url") or item): item
                for item in files
                if isinstance(item, dict)
            }

        return list(
            merge_chat_snapshot(
                file_map(current),
                file_map(incoming),
                file_map(base) if isinstance(base, list) else {},
            ).values()
        )
    return deepcopy(current) if current is not _MISSING else _MISSING


def _by_id(items):
    return {item["id"]: item for item in items or [] if isinstance(item, dict) and item.get("id")}


def _merge_threads(current, incoming, base):
    """The questions asked on selections (src/lib/utils/selection-threads.ts), merged one by one:
    the server writes an answer into its thread while the page saves its own copy of them all."""
    current, incoming, base = _by_id(current), _by_id(incoming), _by_id(base)
    merged = []
    for id in dict.fromkeys([*current, *incoming]):
        ours, theirs, known = current.get(id), incoming.get(id), base.get(id)
        if ours is None or theirs is None:
            if known is None:  # new on one side; else deleted on the other
                merged.append(deepcopy(ours or theirs))
        elif theirs == known or ours == theirs:
            merged.append(deepcopy(ours))
        elif ours == known:
            merged.append(deepcopy(theirs))
        else:
            newer = theirs if (theirs.get("updatedAt") or 0) >= (ours.get("updatedAt") or 0) else ours
            merged.append({**deepcopy(newer), "turns": _merge_turns(
                ours.get("turns"), theirs.get("turns"), (known or {}).get("turns"))})
    return merged


_SETTLED = {"streaming": 0, "interrupted": 1, "error": 1}


def _merge_turns(current, incoming, base):
    current, incoming, base = _by_id(current), _by_id(incoming), _by_id(base)
    merged = []
    for id in dict.fromkeys([*incoming, *current]):
        ours, theirs = current.get(id), incoming.get(id)
        if ours is None or theirs is None:
            if id not in base:
                merged.append(deepcopy(ours or theirs))
            continue
        # a finished answer is never put back to a part of it
        behind = _SETTLED.get(theirs.get("state"), 2) < _SETTLED.get(ours.get("state"), 2)
        merged.append(deepcopy(ours if behind else theirs))
    return merged
