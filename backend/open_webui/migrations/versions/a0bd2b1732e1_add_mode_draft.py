"""Private cross-device drafts for the answer and discussion composers."""
from alembic import op
import sqlalchemy as sa


revision = "a0bd2b1732e1"
down_revision = "f21a2b7c90de"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("mode_draft",
                    sa.Column("user_id", sa.String(), primary_key=True),
                    sa.Column("mode", sa.String(), primary_key=True),
                    sa.Column("revision", sa.String(), nullable=False),
                    sa.Column("data", sa.JSON(), nullable=False))


def downgrade():
    op.drop_table("mode_draft")
