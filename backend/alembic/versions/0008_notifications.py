"""Durable per-account notification read markers and period-report indexes."""
from alembic import op
import sqlalchemy as sa

from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime

revision = "0008_notifications"
down_revision = "0007_account_sessions"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "notification_reads",
        sa.Column("role", sa.String(16), primary_key=True),
        sa.Column("owner_id", sa.Integer(), primary_key=True),
        sa.Column("event_key", sa.String(64), primary_key=True),
        sa.Column("read_at", utc_datetime(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_panel_operations_period", "panel_operations", ["created_at", "status"])
    op.create_index("ix_panel_operations_partner_period", "panel_operations", ["partner_id", "created_at"])
    op.create_index("ix_wallet_ledgers_partner_period", "wallet_ledgers", ["partner_id", "created_at"])
    op.create_index("ix_subscriptions_expired_at", "subscriptions", ["expired_at"])
    op.create_index("ix_subscriptions_partner_expiry", "subscriptions", ["partner_id", "expired_at"])


def downgrade():
    op.drop_index("ix_subscriptions_partner_expiry", table_name="subscriptions")
    op.drop_index("ix_subscriptions_expired_at", table_name="subscriptions")
    op.drop_index("ix_wallet_ledgers_partner_period", table_name="wallet_ledgers")
    op.drop_index("ix_panel_operations_partner_period", table_name="panel_operations")
    op.drop_index("ix_panel_operations_period", table_name="panel_operations")
    op.drop_table("notification_reads")
