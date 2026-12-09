"""Per-occurrence receipts for automatic team schedules."""
from alembic import op
import sqlalchemy as sa

revision = "89cc7d2f3b14"
down_revision = "56ae39c9b742"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "agent_team_schedule_occurrence",
        sa.Column("schedule_id", sa.String(), sa.ForeignKey("agent_team_schedule.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("due_at", sa.BigInteger(), primary_key=True),
        sa.Column("outcome", sa.String(), nullable=False),
        sa.Column("run_team_id", sa.String(), nullable=True),
        sa.Column("detail", sa.Text(), nullable=True),
    )


def downgrade():
    op.drop_table("agent_team_schedule_occurrence")
