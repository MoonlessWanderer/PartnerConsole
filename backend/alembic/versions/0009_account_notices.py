"""Persist minimal important account-security notification events."""
from alembic import op
import sqlalchemy as sa
from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime

revision = "0009_account_notices"
down_revision = "0008_notifications"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "account_notice_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("created_at", utc_datetime(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_account_notice_events_owner", "account_notice_events", ["role", "owner_id", "created_at"])


def downgrade():
    op.drop_index("ix_account_notice_events_owner", table_name="account_notice_events")
    op.drop_table("account_notice_events")
