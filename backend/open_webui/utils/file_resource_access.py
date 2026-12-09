"""File ACL shared by downloads and read-only searches; no need to load file data."""
from open_webui.models.knowledge import Knowledges
from open_webui.utils.access_control import has_access


def can_access_file_metadata(user, *, owner, acl, collection, permission="read"):
    if user.role == "admin" or owner == user.id:
        return True
    # A missing FILE ACL is not a public grant. A linked collection may grant access.
    if acl is not None and has_access(user.id, permission, acl):
        return True
    knowledge = Knowledges.get_knowledge_by_id(collection) if collection else None
    return bool(knowledge and (
        knowledge.user_id == user.id or has_access(user.id, permission, knowledge.access_control)
    ))
