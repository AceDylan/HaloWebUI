"""跨项目协作: one goal over several git repositories.

A group holds the plan for all of them (what each repository does, the agreements between them, which one waits
for which), the settings, and where every part stands. Each part is an ordinary team of its own (``agent_team``,
with ``meta.group``): its worktree, runners, quota pauses, review and release work as for any other team.
utils/team_groups.py moves a group on. ``revision`` goes up with every write: a sweep, a second worker or a
click that read an older state changes nothing.

项目组 (``AgentProjectSet``): repositories the user often changes together, to pick them in one press.
"""

import time
import uuid
from typing import Optional

from open_webui.internal.db import Base, get_db
from open_webui.models.agent_teams import title_or_goal_has
from pydantic import BaseModel, ConfigDict
from sqlalchemy import JSON, BigInteger, Column, Index, Integer, String, Text, and_, or_

# planning → plan_ready | plan_failed → (approve) running → accepting → accepted | rejected → releasing → done |
# release_failed; rolling_back → rolled_back; stopped; cancelled
WORKING = ("planning", "running", "accepting", "accepted", "releasing", "rolling_back")
OVER = ("done", "rolled_back", "stopped", "cancelled")
# it stands still until the user says what next; ``accepted`` too, unless it releases on its own
ASKING = ("plan_ready", "plan_failed", "accepted", "rejected", "release_failed")


class AgentTeamGroup(Base):
    __tablename__ = "agent_team_group"

    id = Column(String, primary_key=True)
    user_id = Column(String, nullable=False)
    title = Column(String, nullable=False)
    goal = Column(Text, nullable=False)
    status = Column(String, nullable=False)
    plan = Column(JSON, nullable=True)
    # {projects: [paths], max_parallel, auto_release, workflow, work_preset, lead_model}
    settings = Column(JSON, nullable=True)
    # {items: {key: {...}}, acceptance: {...}, paused, rollback: [keys]}
    state = Column(JSON, nullable=True)
    error = Column(Text, nullable=True)
    revision = Column(Integer, nullable=False, default=0)
    created_at = Column(BigInteger, nullable=False)
    updated_at = Column(BigInteger, nullable=False)
    approved_at = Column(BigInteger, nullable=True)
    finished_at = Column(BigInteger, nullable=True)

    __table_args__ = (
        Index("ix_agent_team_group_user_updated", "user_id", "updated_at"),
        Index("ix_agent_team_group_status", "status"),
    )


class AgentProjectSet(Base):
    __tablename__ = "agent_project_set"

    id = Column(String, primary_key=True)
    user_id = Column(String, nullable=False)
    name = Column(String, nullable=False)
    projects = Column(JSON, nullable=False)
    created_at = Column(BigInteger, nullable=False)
    updated_at = Column(BigInteger, nullable=False)

    __table_args__ = (Index("ix_agent_project_set_user", "user_id"),)


class AgentTeamGroupModel(BaseModel):
    id: str
    user_id: str
    title: str
    goal: str
    status: str
    plan: Optional[dict] = None
    settings: Optional[dict] = None
    state: Optional[dict] = None
    error: Optional[str] = None
    revision: int = 0
    created_at: int
    updated_at: int
    approved_at: Optional[int] = None
    finished_at: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)


def asks_user(group: AgentTeamGroupModel) -> bool:
    return (group.status in ASKING and not (group.state or {}).get("paused")
            and not (group.status == "accepted" and (group.settings or {}).get("auto_release")))


class AgentProjectSetModel(BaseModel):
    id: str
    user_id: str
    name: str
    projects: list
    created_at: int
    updated_at: int

    model_config = ConfigDict(from_attributes=True)


class AgentTeamGroupsTable:
    def insert(self, user_id: str, goal: str, title: str, settings: dict) -> AgentTeamGroupModel:
        now = int(time.time())
        with get_db() as db:
            row = AgentTeamGroup(id=str(uuid.uuid4()), user_id=user_id, goal=goal, title=title, status="planning",
                                 settings=settings, state={"items": {}}, revision=0, created_at=now, updated_at=now)
            db.add(row)
            db.commit()
            db.refresh(row)
            return AgentTeamGroupModel.model_validate(row)

    def get(self, group_id: str, user_id: str) -> Optional[AgentTeamGroupModel]:
        with get_db() as db:
            row = db.query(AgentTeamGroup).filter_by(id=group_id, user_id=user_id).first()
            return AgentTeamGroupModel.model_validate(row) if row else None

    @staticmethod
    def _of(db, user_id: str, over: bool, query: Optional[str] = None):
        q = db.query(AgentTeamGroup).filter(
            AgentTeamGroup.user_id == user_id,
            AgentTeamGroup.status.in_(OVER) if over else AgentTeamGroup.status.notin_(OVER))
        return q.filter(title_or_goal_has(AgentTeamGroup, query)) if (query or "").strip() else q

    def open_for_user(self, user_id: str, limit: Optional[int] = None, query: Optional[str] = None) -> list[AgentTeamGroupModel]:
        """What is not over, all of it unless *limit* says otherwise: one that waits for the user stays in sight."""
        with get_db() as db:
            rows = (self._of(db, user_id, False, query)
                    .order_by(AgentTeamGroup.updated_at.desc(), AgentTeamGroup.id.desc()).limit(limit).all())
            return [AgentTeamGroupModel.model_validate(row) for row in rows]

    def ended_page_for_user(self, user_id: str, *, limit: int = 10, before: Optional[tuple[int, str]] = None,
                            query: Optional[str] = None) -> tuple[list[AgentTeamGroupModel], bool]:
        """One page of what is over, newest first, after ``before`` (the last row of the page before).
        Returns (groups, whether more follow)."""
        with get_db() as db:
            q = self._of(db, user_id, True, query)
            if before is not None:
                at, last_id = before
                q = q.filter(or_(AgentTeamGroup.updated_at < at,
                                 and_(AgentTeamGroup.updated_at == at, AgentTeamGroup.id < last_id)))
            rows = q.order_by(AgentTeamGroup.updated_at.desc(), AgentTeamGroup.id.desc()).limit(limit + 1).all()
            return [AgentTeamGroupModel.model_validate(row) for row in rows[:limit]], len(rows) > limit

    def count_ended_for_user(self, user_id: str, query: Optional[str] = None) -> int:
        with get_db() as db:
            return self._of(db, user_id, True, query).count()

    def working(self, limit: int = 50) -> list[AgentTeamGroupModel]:
        """What a sweep moves on, the ones it has not touched longest first. Paused ones and those that wait for
        the user to release them stand still: they take none of the *limit* (a paused plan can still time out)."""
        moves = or_(
            AgentTeamGroup.status == "planning",
            and_(AgentTeamGroup.state["paused"].as_boolean().isnot(True),
                 or_(AgentTeamGroup.status != "accepted", AgentTeamGroup.settings["auto_release"].as_boolean().is_(True))))
        with get_db() as db:
            rows = (db.query(AgentTeamGroup).filter(AgentTeamGroup.status.in_(WORKING), moves)
                    .order_by(AgentTeamGroup.updated_at.asc()).limit(limit).all())
            return [AgentTeamGroupModel.model_validate(row) for row in rows]

    def update(self, group: AgentTeamGroupModel, **fields) -> Optional[AgentTeamGroupModel]:
        """Write over exactly the state *group* was read in; None when somebody was faster."""
        with get_db() as db:
            count = (db.query(AgentTeamGroup).filter_by(id=group.id, user_id=group.user_id, revision=group.revision)
                     .update({**fields, "revision": group.revision + 1, "updated_at": int(time.time())}, synchronize_session=False))
            if count != 1:
                db.rollback()
                return None
            db.commit()
            row = db.query(AgentTeamGroup).filter_by(id=group.id).first()
            return AgentTeamGroupModel.model_validate(row) if row else None

    def delete(self, group: AgentTeamGroupModel) -> bool:
        with get_db() as db:
            count = (db.query(AgentTeamGroup).filter_by(id=group.id, user_id=group.user_id, revision=group.revision)
                     .delete(synchronize_session=False))
            db.commit()
            return count == 1


class AgentProjectSetsTable:
    def list_for_user(self, user_id: str) -> list[AgentProjectSetModel]:
        with get_db() as db:
            rows = db.query(AgentProjectSet).filter_by(user_id=user_id).order_by(AgentProjectSet.created_at.asc()).all()
            return [AgentProjectSetModel.model_validate(row) for row in rows]

    def save(self, user_id: str, name: str, projects: list) -> AgentProjectSetModel:
        """A set of that name is replaced: saving twice does not leave two of them."""
        now = int(time.time())
        with get_db() as db:
            row = db.query(AgentProjectSet).filter_by(user_id=user_id, name=name).first()
            if row is None:
                row = AgentProjectSet(id=str(uuid.uuid4()), user_id=user_id, name=name, created_at=now)
                db.add(row)
            row.projects, row.updated_at = list(projects), now
            db.commit()
            db.refresh(row)
            return AgentProjectSetModel.model_validate(row)

    def delete(self, set_id: str, user_id: str) -> bool:
        with get_db() as db:
            count = db.query(AgentProjectSet).filter_by(id=set_id, user_id=user_id).delete(synchronize_session=False)
            db.commit()
            return count == 1


AgentTeamGroups = AgentTeamGroupsTable()
AgentProjectSets = AgentProjectSetsTable()
