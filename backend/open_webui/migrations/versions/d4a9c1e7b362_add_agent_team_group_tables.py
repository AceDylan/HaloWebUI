"""Add agent_team_group and agent_project_set tables (跨项目协作)

Revision ID: d4a9c1e7b362
Revises: b7d3f9a2c4e8
Create Date: 2026-12-22 00:00:00.000000

One row per goal that is worked on in several git repositories (the plan over all of them and where every
part stands), and the user's saved sets of repositories.
"""

from alembic import op
import sqlalchemy as sa

revision = "d4a9c1e7b362"
down_revision = "b7d3f9a2c4e8"
branch_labels = None
depends_on = None

GROUPS = "agent_team_group"
SETS = "agent_project_set"


def upgrade():
    tables = sa.inspect(op.get_bind()).get_table_names()

    if GROUPS not in tables:
        op.create_table(
            GROUPS,
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("title", sa.String(), nullable=False),
            sa.Column("goal", sa.Text(), nullable=False),
            sa.Column("status", sa.String(), nullable=False),
            sa.Column("plan", sa.JSON(), nullable=True),
            sa.Column("settings", sa.JSON(), nullable=True),
            sa.Column("state", sa.JSON(), nullable=True),
            sa.Column("error", sa.Text(), nullable=True),
            sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.BigInteger(), nullable=False),
            sa.Column("updated_at", sa.BigInteger(), nullable=False),
            sa.Column("approved_at", sa.BigInteger(), nullable=True),
            sa.Column("finished_at", sa.BigInteger(), nullable=True),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_agent_team_group_user_updated", GROUPS, ["user_id", "updated_at"])
        op.create_index("ix_agent_team_group_status", GROUPS, ["status"])
    if SETS not in tables:
        op.create_table(
            SETS,
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("name", sa.String(), nullable=False),
            sa.Column("projects", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.BigInteger(), nullable=False),
            sa.Column("updated_at", sa.BigInteger(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_agent_project_set_user", SETS, ["user_id"])


def downgrade():
    tables = sa.inspect(op.get_bind()).get_table_names()

    if SETS in tables:
        op.drop_index("ix_agent_project_set_user", table_name=SETS)
        op.drop_table(SETS)
    if GROUPS in tables:
        op.drop_index("ix_agent_team_group_status", table_name=GROUPS)
        op.drop_index("ix_agent_team_group_user_updated", table_name=GROUPS)
        op.drop_table(GROUPS)
