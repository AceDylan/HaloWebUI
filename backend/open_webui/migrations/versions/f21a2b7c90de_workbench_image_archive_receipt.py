"""Keep a small archive receipt even after a workbench image/history is removed."""

from alembic import op
import sqlalchemy as sa

revision = "f21a2b7c90de"
down_revision = "89cc7d2f3b14"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "image_studio_archive_receipt",
        sa.Column("user_id", sa.String(), primary_key=True),
        sa.Column("run_id", sa.String(), primary_key=True),
        sa.Column("gallery_count", sa.Integer(), nullable=False),
    )


def downgrade():
    op.drop_table("image_studio_archive_receipt")
