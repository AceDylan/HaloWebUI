"""协作台定时: a team that runs again on a schedule (每天 / 每周 / 每月 at a time).

The team itself is the template: each run is a new team with its goal and its plan (see
utils/team_repeat.py). The schedule lives in its own row, not in the team's ``meta``: the
team's meta is rewritten whole by the live sync, which would undo a moved ``next_run_at``
and run the same occurrence twice.
"""

import hashlib
import json
import time
import uuid
from typing import Optional

from open_webui.internal.db import Base, get_db
from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Boolean, Column, ForeignKey, Index, Integer, String, Text, and_
from sqlalchemy.exc import IntegrityError


class AgentTeamSchedule(Base):
    __tablename__ = "agent_team_schedule"

    id = Column(String, primary_key=True)
    user_id = Column(String, nullable=False)
    team_id = Column(String, nullable=False)
    # daily / weekly / monthly
    freq = Column(String, nullable=False)
    # "HH:MM" in ``tz``
    time = Column(String, nullable=False)
    # weekly: 0 = Monday … 6 = Sunday; monthly: day of the month 1-28
    weekday = Column(Integer, nullable=True)
    day = Column(Integer, nullable=True)
    tz = Column(String, nullable=False)
    enabled = Column(Boolean, nullable=False)
    next_run_at = Column(BigInteger, nullable=True)
    last_run_at = Column(BigInteger, nullable=True)
    last_team_id = Column(String, nullable=True)
    last_error = Column(Text, nullable=True)
    created_at = Column(BigInteger, nullable=False)
    updated_at = Column(BigInteger, nullable=False)

    __table_args__ = (
        Index("ix_agent_team_schedule_team", "team_id", unique=True),
        Index("ix_agent_team_schedule_due", "enabled", "next_run_at"),
    )


# Bound both the list response and retained rows. No historic events are invented on upgrade.
OCCURRENCE_LIMIT = 20


class TeamScheduleOccurrence(Base):
    __tablename__ = "agent_team_schedule_occurrence"
    schedule_id = Column(String, ForeignKey("agent_team_schedule.id", ondelete="CASCADE"), primary_key=True)
    due_at = Column(BigInteger, primary_key=True)
    outcome = Column(String, nullable=False)
    run_team_id = Column(String, nullable=True)
    detail = Column(Text, nullable=True)


class AgentTeamScheduleModel(BaseModel):
    id: str
    user_id: str
    team_id: str
    freq: str
    time: str
    weekday: Optional[int] = None
    day: Optional[int] = None
    tz: str
    enabled: bool
    next_run_at: Optional[int] = None
    last_run_at: Optional[int] = None
    last_team_id: Optional[str] = None
    last_error: Optional[str] = None
    created_at: int
    updated_at: int

    model_config = ConfigDict(from_attributes=True)


# Only user-editable state. A sweep advances next_run_at and writes receipts, not a new rule.
_RULE_FIELDS = ("freq", "time", "weekday", "day", "tz", "enabled")


def rule_revision(rule) -> str:
    state = [getattr(rule, field) for field in _RULE_FIELDS]
    return hashlib.sha256(json.dumps(state, separators=(",", ":")).encode()).hexdigest()


def _matching_rule(query, revision):
    """Match the actual fields again *in the mutation*, not just in this read (multi-worker)."""
    if not revision:
        return None
    row = query.with_entities(*(getattr(AgentTeamSchedule, field) for field in _RULE_FIELDS)).first()
    if row is None or rule_revision(row) != revision:
        return None
    return query.filter_by(**{field: getattr(row, field) for field in _RULE_FIELDS})


class AgentTeamSchedulesTable:
    def get_for_team(self, team_id: str, user_id: str) -> Optional[AgentTeamScheduleModel]:
        with get_db() as db:
            row = db.query(AgentTeamSchedule).filter_by(team_id=team_id, user_id=user_id).first()
            return AgentTeamScheduleModel.model_validate(row) if row else None

    def list_for_user(self, user_id: str) -> list[AgentTeamScheduleModel]:
        with get_db() as db:
            rows = (db.query(AgentTeamSchedule).filter_by(user_id=user_id)
                    .order_by(AgentTeamSchedule.created_at.asc()).all())
            return [AgentTeamScheduleModel.model_validate(row) for row in rows]

    def due(self, now: int, limit: int = 20) -> list[AgentTeamScheduleModel]:
        with get_db() as db:
            rows = (db.query(AgentTeamSchedule)
                    .filter(AgentTeamSchedule.enabled.is_(True),
                            AgentTeamSchedule.next_run_at.isnot(None),
                            AgentTeamSchedule.next_run_at <= now)
                    .order_by(AgentTeamSchedule.next_run_at.asc()).limit(limit).all())
            return [AgentTeamScheduleModel.model_validate(row) for row in rows]

    def save_rule(
        self, user_id: str, team_id: str, schedule_id: Optional[str], *,
        expected_revision: Optional[str] = None, **fields
    ) -> Optional[AgentTeamScheduleModel]:
        """Create only if absent, or edit only the same instance and rule the caller saw."""
        now = int(time.time())
        with get_db() as db:
            query = db.query(AgentTeamSchedule).filter_by(team_id=team_id, user_id=user_id)
            if schedule_id is None:
                if expected_revision is not None:
                    return None
                row = AgentTeamSchedule(id=str(uuid.uuid4()), user_id=user_id, team_id=team_id,
                                        created_at=now, updated_at=now, **fields)
                db.add(row)
                try:
                    db.flush()  # unique team_id arbitrates simultaneous creates across workers
                except IntegrityError:
                    db.rollback()
                    if query.first() is not None:
                        return None
                    raise
            else:
                query = query.filter_by(id=schedule_id)
                seen = _matching_rule(query, expected_revision)
                if seen is None or not seen.update({**fields, "updated_at": now}, synchronize_session=False):
                    return None
                row = query.one()
            result = AgentTeamScheduleModel.model_validate(row)
            db.commit()
            return result

    def compare_set_enabled(self, current: AgentTeamScheduleModel, enabled: bool,
                            next_at: Optional[int]) -> Optional[AgentTeamScheduleModel]:
        """Don't overwrite concurrent timing edits, a scheduler claim or a replacement row."""
        with get_db() as db:
            query = db.query(AgentTeamSchedule).filter_by(
                id=current.id, team_id=current.team_id, user_id=current.user_id,
            )
            changed = query.filter_by(
                enabled=current.enabled, next_run_at=current.next_run_at,
                freq=current.freq, time=current.time, weekday=current.weekday, day=current.day, tz=current.tz,
            ).update({"enabled": enabled, "next_run_at": next_at, "updated_at": int(time.time())},
                     synchronize_session=False)
            if not changed:
                return None
            result = AgentTeamScheduleModel.model_validate(query.one())
            db.commit()
            return result

    def claim(self, schedule_id: str, due_at: int, next_run_at: int) -> bool:
        """Move a due schedule to its next occurrence; False when another sweep (or an edit)
        already moved it — so one occurrence starts one run."""
        with get_db() as db:
            count = (db.query(AgentTeamSchedule)
                     .filter_by(id=schedule_id, enabled=True, next_run_at=due_at)
                     .update({"next_run_at": next_run_at, "updated_at": int(time.time())},
                             synchronize_session=False))
            if not count:
                return False
            occurrence = db.get(TeamScheduleOccurrence, (schedule_id, due_at))
            if occurrence is not None:
                db.commit()  # An edited clock can revisit an old due time: advance but don't replay.
                return False
            db.add(TeamScheduleOccurrence(schedule_id=schedule_id, due_at=due_at, outcome="unknown"))
            db.flush()
            rows = db.query(TeamScheduleOccurrence).filter_by(schedule_id=schedule_id)
            # A range DELETE instead of a growing IN list or a DELETE with LIMIT (not portable).
            cutoff = rows.order_by(TeamScheduleOccurrence.due_at.desc()).offset(OCCURRENCE_LIMIT - 1).first()
            if cutoff is not None:
                rows.filter(TeamScheduleOccurrence.due_at < cutoff.due_at).delete(synchronize_session=False)
            db.commit()
            return True

    def link_run(self, schedule_id: str, due_at: int, next_at: int, team_id: str) -> bool:
        """Record the *actual newly created* local team before any external dispatch."""
        with get_db() as db:
            schedule = db.query(AgentTeamSchedule).filter_by(id=schedule_id, enabled=True, next_run_at=next_at)
            newer = db.query(TeamScheduleOccurrence).filter(
                TeamScheduleOccurrence.schedule_id == schedule_id, TeamScheduleOccurrence.due_at > due_at
            ).exists()
            if not schedule.filter(~newer).update({"last_team_id": team_id}, synchronize_session=False):
                return False  # a newer claim/edit won before dispatch: never start an untracked run
            linked = (db.query(TeamScheduleOccurrence)
                      .filter_by(schedule_id=schedule_id, due_at=due_at, outcome="unknown", run_team_id=None)
                      .update({"run_team_id": team_id}, synchronize_session=False))
            if not linked:
                db.rollback()
                return False
            db.commit()
            return True

    def run_outcome(self, schedule_id: str, team_id: str) -> Optional[str]:
        with get_db() as db:
            return db.query(TeamScheduleOccurrence.outcome).filter_by(
                schedule_id=schedule_id, run_team_id=team_id
            ).scalar()

    def confirm_started(self, schedule_id: str, team_id: str) -> None:
        # A live snapshot can resolve a lost POST receipt without rewriting later skips/summary.
        with get_db() as db:
            db.query(TeamScheduleOccurrence).filter_by(schedule_id=schedule_id, run_team_id=team_id,
                                                       outcome="unknown").update(
                {"outcome": "started", "detail": "已通过原协作的看板核实启动"}, synchronize_session=False
            )
            db.commit()

    def finish(self, schedule_id: str, due_at: int, next_at: int, outcome: str,
               detail: Optional[str] = None, **summary) -> None:
        with get_db() as db:
            # Don't demote a start that a concurrent board refresh already verified.
            receipt = db.query(TeamScheduleOccurrence).filter_by(schedule_id=schedule_id, due_at=due_at)
            if outcome == "unknown":
                receipt = receipt.filter_by(outcome="unknown")
            if not receipt.update({"outcome": outcome, "detail": (detail or "")[:400] or None},
                                  synchronize_session=False):
                return
            # A late reply from an older occurrence can't overwrite a later run, edit, or pause.
            db.query(AgentTeamSchedule).filter_by(id=schedule_id, next_run_at=next_at).update(
                {**summary, "last_error": (detail or "")[:400] or None, "updated_at": int(time.time())},
                synchronize_session=False)
            db.commit()

    def histories(self, user_id: str) -> dict[str, list[dict]]:
        from open_webui.models.agent_teams import AgentTeam

        with get_db() as db:
            rows = (db.query(TeamScheduleOccurrence, AgentTeam.id)
                    .join(AgentTeamSchedule, AgentTeamSchedule.id == TeamScheduleOccurrence.schedule_id)
                    .outerjoin(AgentTeam, and_(AgentTeam.id == TeamScheduleOccurrence.run_team_id,
                                               AgentTeam.user_id == user_id))
                    .filter(AgentTeamSchedule.user_id == user_id)
                    .order_by(TeamScheduleOccurrence.schedule_id, TeamScheduleOccurrence.due_at.desc()))
            result: dict[str, list[dict]] = {}
            for item, actual_id in rows:
                result.setdefault(item.schedule_id, []).append(
                    {"due_at": item.due_at, "outcome": item.outcome, "detail": item.detail, "team_id": actual_id})
            return result

    def record(self, schedule_id: str, **fields) -> None:
        fields["updated_at"] = int(time.time())
        with get_db() as db:
            db.query(AgentTeamSchedule).filter_by(id=schedule_id).update(fields, synchronize_session=False)
            db.commit()

    def delete_for_team(self, team_id: str, user_id: str, schedule_id: Optional[str] = None,
                        *, expected_revision: Optional[str] = None) -> bool:
        with get_db() as db:
            query = db.query(AgentTeamSchedule).filter_by(team_id=team_id, user_id=user_id)
            if schedule_id is None:  # internal cleanup when deleting the source team itself
                schedule_id = query.with_entities(AgentTeamSchedule.id).scalar()
                seen = query.filter_by(id=schedule_id)
            else:
                seen = _matching_rule(query.filter_by(id=schedule_id), expected_revision)
            if seen is None or not seen.delete(synchronize_session=False):
                return False
            # For SQLite hosts without FK cascades. Only ever delete receipts of the matched row.
            db.query(TeamScheduleOccurrence).filter_by(schedule_id=schedule_id).delete(synchronize_session=False)
            db.commit()
            return True


AgentTeamSchedules = AgentTeamSchedulesTable()
