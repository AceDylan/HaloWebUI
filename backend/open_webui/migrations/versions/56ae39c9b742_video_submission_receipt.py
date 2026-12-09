"""Owner-scoped video submission receipts.

Revision ID: 56ae39c9b742
Revises: e8a4c2d6f1b3
"""
from alembic import op
import sqlalchemy as sa

revision = "56ae39c9b742"
down_revision = "e8a4c2d6f1b3"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "video_task_receipt",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("chat_id", sa.String(), nullable=False),
        sa.Column("ready", sa.Boolean(), nullable=False),
    )


def downgrade():
    op.drop_table("video_task_receipt")
