"""Two-step sign-in: the TOTP secret and recovery code hashes on the auth row

Revision ID: e8a4c2d6f1b3
Revises: c3d9e7a1b5f2
Create Date: 2026-12-09 00:00:00.000000

``auth.totp`` holds JSON (utils/totp.py, models/auths.py): the enabled secret,
the last accepted step, the recovery code hashes, and a pending secret while
setup is waiting for its first code. NULL means two-step sign-in is off.
"""

from alembic import op
import sqlalchemy as sa

revision = "e8a4c2d6f1b3"
down_revision = "c3d9e7a1b5f2"
branch_labels = None
depends_on = None


def upgrade():
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("auth")}
    if "totp" not in columns:
        op.add_column("auth", sa.Column("totp", sa.Text(), nullable=True))


def downgrade():
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("auth")}
    if "totp" in columns:
        with op.batch_alter_table("auth") as batch_op:
            batch_op.drop_column("totp")
