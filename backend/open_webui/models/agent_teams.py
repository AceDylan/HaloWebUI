"""协作台 (agent teams): who owns which collaboration task, which chat it came from, the lead's
plan before it is approved, and where it runs once approved.

Tasks, dependencies, attempts, member messages and events are NOT stored here: once a team
is approved they live on its Hermes Kanban board (``board``), and HaloWebUI reads them through
Hermes' ``/v1/halo-teams`` API. This row is the ownership / chat link and the approval record.
"""

import json
import time
import uuid
from typing import Optional

from open_webui.internal.db import Base, get_db
from pydantic import BaseModel, ConfigDict
from sqlalchemy import JSON, BigInteger, Column, Index, String, Text, and_, case, cast, func, not_, or_, text

from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError


# planning → plan_ready | plan_failed → (approve) starting → running | start_failed; cancelled
TEAM_STATUSES = ("planning", "plan_ready", "plan_failed", "starting", "start_failed", "running", "cancelled")
TEAM_LIST_LIMIT = 100

# The 协作台 list's filters (TeamsHome bucketOf): 进行中 / 待批准 / 已完成 / 已结束.
TEAM_BUCKETS = ("active", "review", "done", "ended")
_ENDED_STATUSES = ("cancelled", "plan_failed", "start_failed", "stopped")


def bucket_of(status: Optional[str], phase: Optional[str], waiting: bool = False) -> str:
    """Which filter of the list a team is under (a running team by its board's phase). ``review`` is
    「等你处理」: a plan to approve, or *waiting* (waits_for_user) for the user's say."""
    state = (phase or "running") if status == "running" else (status or "")
    if state == "plan_ready" or (waiting and state not in _ENDED_STATUSES):
        return "review"
    if state == "completed":
        return "done"
    if state in _ENDED_STATUSES:
        return "ended"
    return "active"


def _like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class AgentTeam(Base):
    __tablename__ = "agent_team"

    id = Column(String, primary_key=True)
    user_id = Column(String, nullable=False)
    chat_id = Column(String, nullable=True)
    title = Column(String, nullable=False)
    goal = Column(Text, nullable=False)
    status = Column(String, nullable=False)
    # Last live phase seen on the board (running / attention / paused / stopped / completed).
    phase = Column(String, nullable=True)
    plan = Column(JSON, nullable=True)
    error = Column(Text, nullable=True)
    board = Column(String, nullable=True)
    created_at = Column(BigInteger, nullable=False)
    updated_at = Column(BigInteger, nullable=False)
    approved_at = Column(BigInteger, nullable=True)
    finished_at = Column(BigInteger, nullable=True)
    meta = Column(JSON, nullable=True)

    __table_args__ = (
        Index("ix_agent_team_user_updated", "user_id", "updated_at"),
        Index("ix_agent_team_user_chat", "user_id", "chat_id"),
    )


class AgentTeamModel(BaseModel):
    id: str
    user_id: str
    chat_id: Optional[str] = None
    title: str
    goal: str
    status: str
    phase: Optional[str] = None
    plan: Optional[dict] = None
    error: Optional[str] = None
    board: Optional[str] = None
    created_at: int
    updated_at: int
    approved_at: Optional[int] = None
    finished_at: Optional[int] = None
    meta: Optional[dict] = None

    model_config = ConfigDict(from_attributes=True)


def waits_for_user(status: Optional[str], phase: Optional[str], progress: Optional[dict]) -> bool:
    """A running team that stands still until the user says something, from its last read of Hermes
    (``meta.progress``): a member's question or a failed task, a quota to decide about, or, once it is
    finished, a release that did not go out."""
    progress = progress if isinstance(progress, dict) else {}
    if status != "running" or phase == "stopped":
        return False
    if (progress.get("quota") or {}).get("ask"):
        return True
    if phase == "completed":
        return bool(progress.get("release"))
    return phase == "attention" or bool(progress.get("attention"))


def _waits_condition():
    """waits_for_user as SQL (0 / 1: a team without progress is no NULL in a NOT)."""
    phase = func.coalesce(AgentTeam.phase, "")

    def count(*path: str):
        return func.coalesce(AgentTeam.meta[("progress", *path)].as_integer(), 0) > 0

    return case((and_(AgentTeam.status == "running", phase != "stopped",
                      or_(count("quota", "ask"),
                          and_(phase == "completed", AgentTeam.meta[("progress", "release", "state")].as_string().isnot(None)),
                          and_(phase != "completed", or_(phase == "attention", count("attention"))))), 1),
                else_=0)


def _bucket_condition(bucket: str):
    """bucket_of as SQL."""
    phase = func.coalesce(AgentTeam.phase, "")
    running = AgentTeam.status == "running"
    review = or_(AgentTeam.status == "plan_ready", _waits_condition() == 1)
    done = or_(AgentTeam.status == "completed", and_(running, phase == "completed"))
    ended = or_(AgentTeam.status.in_(_ENDED_STATUSES), and_(running, phase == "stopped"))
    if bucket == "review":
        return review
    if bucket == "done":
        return and_(done, not_(review))
    if bucket == "ended":
        return ended
    if bucket == "unfinished":  # at work or waiting for approval, whoever's turn it is
        return not_(or_(done, ended))
    return not_(or_(review, done, ended))


def title_or_goal_has(model, query: str):
    needle = f"%{_like_escape(query.strip()[:200])}%"
    return or_(model.title.ilike(needle, escape="\\"), model.goal.ilike(needle, escape="\\"))


class AgentTeamsTable:
    def insert(self, user_id: str, goal: str, chat_id: Optional[str], title: str,
               meta: Optional[dict] = None) -> AgentTeamModel:
        return self._insert(str(uuid.uuid4()), user_id, goal, chat_id, title, meta)

    def _insert(self, team_id, user_id, goal, chat_id, title, meta):
        now = int(time.time())
        with get_db() as db:
            row = AgentTeam(id=team_id, user_id=user_id, chat_id=chat_id or None, title=title,
                            goal=goal, status="planning", created_at=now, updated_at=now, meta=meta or {})
            db.add(row)
            db.commit()
            db.refresh(row)
            return AgentTeamModel.model_validate(row)

    @staticmethod
    def dispatch_id(user_id: str, chat_id: str, reply_id: str) -> str:
        # The PK itself is the durable unique claim, also across workers. Explicitly sending
        # again/regenerating creates a *new reply*, hence a new team. No prompt text is hashed.
        key = json.dumps([user_id, chat_id, reply_id], ensure_ascii=True, separators=(",", ":"))
        return str(uuid.uuid5(uuid.NAMESPACE_URL, "halowebui/team-dispatch/v1/" + key))

    def claim_dispatch(self, user_id, chat_id, reply_id, goal, title, meta):
        team_id = self.dispatch_id(user_id, chat_id, reply_id)
        try:
            return self._insert(team_id, user_id, goal, chat_id, title, meta), True
        except IntegrityError:
            existing = self.get(team_id, user_id)
            if existing is None or existing.chat_id != chat_id:
                raise
            return existing, False

    @staticmethod
    def repeat_id(user_id: str, source_id: str, key: str) -> str:
        # Separate from chat dispatch IDs. The DB primary key is the cross-worker claim.
        payload = json.dumps([user_id, source_id, key], ensure_ascii=True, separators=(",", ":"))
        return str(uuid.uuid5(uuid.NAMESPACE_URL, "halowebui/manual-repeat/v1/" + payload))

    @staticmethod
    def group_part_id(group_id: str, part: str, attempt: int) -> str:
        # One team per repository (or joint acceptance) and try of a 跨项目协作, whoever starts it.
        payload = json.dumps([group_id, part, attempt], ensure_ascii=True, separators=(",", ":"))
        return str(uuid.uuid5(uuid.NAMESPACE_URL, "halowebui/team-group/v1/" + payload))

    def claim_group_part(self, team_id, user_id, goal, title, meta):
        """(team, True) for the caller that made it; (the team that is there, False) for a second one."""
        try:
            return self._insert(team_id, user_id, goal, None, title, meta), True
        except IntegrityError:
            existing = self.get(team_id, user_id)
            if existing is None or ((existing.meta or {}).get("group") or {}).get("id") != (meta.get("group") or {}).get("id"):
                raise
            return existing, False

    def claim_repeat(self, team_id, source, meta):
        try:
            return self._insert(team_id, source.user_id, source.goal, None, source.title, meta), True
        except IntegrityError:
            existing = self.get(team_id, source.user_id)
            if existing is None or (existing.meta or {}).get("repeat_of") != source.id:
                raise
            return existing, False

    def get(self, team_id: str, user_id: str) -> Optional[AgentTeamModel]:
        with get_db() as db:
            row = db.query(AgentTeam).filter_by(id=team_id, user_id=user_id).first()
            return AgentTeamModel.model_validate(row) if row else None

    def ids_for_user(self, user_id: str) -> set[str]:
        with get_db() as db:
            return {row[0] for row in db.query(AgentTeam.id).filter(AgentTeam.user_id == user_id)}

    def list_for_user(self, user_id: str, chat_id: Optional[str] = None,
                      limit: int = TEAM_LIST_LIMIT) -> list[AgentTeamModel]:
        with get_db() as db:
            query = db.query(AgentTeam).filter(AgentTeam.user_id == user_id)
            if chat_id:
                query = query.filter(AgentTeam.chat_id == chat_id)
            rows = query.order_by(AgentTeam.updated_at.desc()).limit(max(1, min(limit, TEAM_LIST_LIMIT))).all()
            return [AgentTeamModel.model_validate(row) for row in rows]

    def page_for_user(self, user_id: str, *, limit: int = 30, before: Optional[tuple[int, str]] = None,
                      query: Optional[str] = None, bucket: Optional[str] = None
                      ) -> tuple[list[AgentTeamModel], bool]:
        """One page of the user's teams, newest first (``updated_at``, then id), after ``before``
        (the last row of the page before), in one filter of the list and matching ``query`` in the
        title or the goal. Returns (teams, whether more follow)."""
        limit = max(1, min(int(limit), TEAM_LIST_LIMIT))
        with get_db() as db:
            q = db.query(AgentTeam).filter(AgentTeam.user_id == user_id)
            if bucket in TEAM_BUCKETS:
                q = q.filter(_bucket_condition(bucket))
            if (query or "").strip():
                q = q.filter(title_or_goal_has(AgentTeam, query))
            if before is not None:
                at, last_id = before
                q = q.filter(or_(AgentTeam.updated_at < at, and_(AgentTeam.updated_at == at, AgentTeam.id < last_id)))
            rows = q.order_by(AgentTeam.updated_at.desc(), AgentTeam.id.desc()).limit(limit + 1).all()
            return [AgentTeamModel.model_validate(row) for row in rows[:limit]], len(rows) > limit

    def counts_for_user(self, user_id: str, query: Optional[str] = None) -> dict[str, int]:
        """How many of the user's teams are under each filter (and in all), in one grouped read."""
        counts = {"all": 0, **{bucket: 0 for bucket in TEAM_BUCKETS}}
        with get_db() as db:
            q = db.query(AgentTeam.status, AgentTeam.phase, _waits_condition().label("waits"), func.count(AgentTeam.id)).filter(
                AgentTeam.user_id == user_id)
            if (query or "").strip():
                q = q.filter(title_or_goal_has(AgentTeam, query))
            for status, phase, waits, n in q.group_by(AgentTeam.status, AgentTeam.phase, text("waits")).all():
                counts[bucket_of(status, phase, bool(waits))] += int(n)
                counts["all"] += int(n)
        return counts

    def list_current_for_user(self, user_id: str, since: int, limit: int = TEAM_LIST_LIMIT) -> list[AgentTeamModel]:
        """The teams the sidebar badge follows: those at work or waiting for the user, and any that
        changed since ``since`` (so it sees a team finish or fail) — never the whole history."""
        with get_db() as db:
            rows = (db.query(AgentTeam)
                    .filter(AgentTeam.user_id == user_id)
                    .filter(or_(_bucket_condition("unfinished"), _bucket_condition("review"), AgentTeam.updated_at >= since))
                    .order_by(AgentTeam.updated_at.desc(), AgentTeam.id.desc())
                    .limit(max(1, min(limit, TEAM_LIST_LIMIT))).all())
            return [AgentTeamModel.model_validate(row) for row in rows]

    def list_working_for_user(self, user_id: str, limit: int = 10) -> list[AgentTeamModel]:
        """The teams 运行中 lists: planning, waiting for approval or at work (not finished)."""
        with get_db() as db:
            rows = (db.query(AgentTeam)
                    .filter(AgentTeam.user_id == user_id)
                    .filter(_bucket_condition("unfinished"))
                    .order_by(AgentTeam.updated_at.desc(), AgentTeam.id.desc())
                    .limit(max(1, limit)).all())
            return [AgentTeamModel.model_validate(row) for row in rows]

    def list_finishing_for_user(self, user_id: str, since: int, limit: int = 10) -> list[AgentTeamModel]:
        """Teams whose members finished after ``since`` and whose result is not settled yet (being
        written, checked or drawn): 运行中 keeps them until it is."""
        with get_db() as db:
            rows = (db.query(AgentTeam)
                    .filter(AgentTeam.user_id == user_id, AgentTeam.status == "running",
                            AgentTeam.phase == "completed", AgentTeam.finished_at >= since)
                    .order_by(AgentTeam.finished_at.desc())
                    .limit(max(1, limit)).all())
            return [AgentTeamModel.model_validate(row) for row in rows if not (row.meta or {}).get("settled")]

    def list_without_chat(self, user_id: str, limit: int, exclude: Optional[set] = None) -> list[AgentTeamModel]:
        """Teams from before teams had chats (no ``chat_id``), newest first."""
        with get_db() as db:
            q = db.query(AgentTeam).filter(AgentTeam.user_id == user_id, AgentTeam.chat_id.is_(None))
            if exclude:
                q = q.filter(AgentTeam.id.notin_(list(exclude)))
            rows = q.order_by(AgentTeam.updated_at.desc()).limit(max(1, limit)).all()
            return [AgentTeamModel.model_validate(row) for row in rows]

    def pending_telegram_plans(self, after: str = "", limit: int = 32) -> list[AgentTeamModel]:
        with get_db() as db:
            rows = (db.query(AgentTeam).filter(AgentTeam.status == "plan_ready", AgentTeam.id > after,
                                           AgentTeam.meta["tg_plan_pending"].as_boolean().is_(True))
                    .order_by(AgentTeam.id).limit(limit).all())
            return [AgentTeamModel.model_validate(row) for row in rows]

    def update(self, team_id: str, user_id: str, *, expect_status: Optional[tuple] = None,
               meta_patch: Optional[dict] = None, expect_updated_at: Optional[int] = None,
               expect_plan_revision: Optional[str] = None, expect_input_receipt_key: Optional[str] = None, **fields) -> Optional[AgentTeamModel]:
        """Update the user's team; with ``expect_status`` only while its status is one of those
        (None when the team is gone or its status moved on — a concurrent click lost)."""
        with get_db() as db:
            query = db.query(AgentTeam).filter_by(id=team_id, user_id=user_id)
            if expect_status:
                query = query.filter(AgentTeam.status.in_(list(expect_status)))
            if expect_updated_at is not None:
                query = query.filter_by(updated_at=expect_updated_at)
            if expect_input_receipt_key is not None:
                query = query.filter(AgentTeam.meta["input_receipt_key"].as_string() == expect_input_receipt_key)
            if expect_plan_revision is not None:
                query = query.filter(AgentTeam.meta["tg_plan_revision"].as_string() == expect_plan_revision)
            if meta_patch:
                # SQLite and PostgreSQL both evaluate this expression on the locked current row.
                base = func.coalesce(func.nullif(cast(AgentTeam.meta, Text), "null"), "{}")
                if db.get_bind().dialect.name == "postgresql":
                    fields["meta"] = cast(base, JSONB).op("||")(cast(json.dumps(meta_patch), JSONB))
                else:
                    args = []
                    for key, value in meta_patch.items():
                        args.extend([f'$.{key}', func.json(json.dumps(value))])
                    fields["meta"] = func.json_set(base, *args)
            fields["updated_at"] = int(time.time())
            if query.update(fields, synchronize_session=False) != 1:
                db.rollback()
                return None
            db.commit()
            row = db.query(AgentTeam).filter_by(id=team_id, user_id=user_id).first()
            return AgentTeamModel.model_validate(row) if row else None

    def delete(self, team_id: str, user_id: str, *, observed: Optional[AgentTeamModel] = None) -> bool:
        with get_db() as db:
            query = db.query(AgentTeam).filter_by(id=team_id, user_id=user_id)
            if observed is not None:
                query = query.filter_by(status=observed.status, phase=observed.phase)
            count = query.delete(synchronize_session=False)
            db.commit()
            return count == 1


AgentTeams = AgentTeamsTable()
