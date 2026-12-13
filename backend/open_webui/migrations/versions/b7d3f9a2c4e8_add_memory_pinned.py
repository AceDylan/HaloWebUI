"""置顶记忆: a pinned flag on memory rows

Revision ID: b7d3f9a2c4e8
Revises: da7cf6cf8599
Create Date: 2026-12-13 00:00:00.000000

A pinned memory goes with every chat message while memory is on, not only when it
is the closest match to the question (models/memories.py MAX_PINNED_MEMORIES).
Existing memories start unpinned.
"""

from alembic import op
import sqlalchemy as sa

revision = "b7d3f9a2c4e8"
down_revision = "da7cf6cf8599"
branch_labels = None
depends_on = None


def upgrade():
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("memory")}
    if "pinned" not in columns:
        op.add_column(
            "memory",
            sa.Column("pinned", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade():
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("memory")}
    if "pinned" in columns:
        with op.batch_alter_table("memory") as batch_op:
            batch_op.drop_column("pinned")
