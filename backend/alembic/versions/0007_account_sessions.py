"""Durable sessions and login events. Legacy tokens require one fresh login."""
from alembic import op
import sqlalchemy as sa

revision = "0007_account_sessions"
down_revision = "0006_product_policy"
branch_labels = None
depends_on = None

OPTIONS = dict(mysql_engine="InnoDB", mysql_charset="utf8mb4", mysql_collate="utf8mb4_0900_bin")


def upgrade():
    op.create_table(
        "account_sessions",
        sa.Column("jti", sa.String(32), primary_key=True),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("device", sa.String(32), nullable=False),
        sa.Column("browser", sa.String(32), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.Column("last_active_at", sa.BigInteger(), nullable=False),
        sa.Column("revoked_at", sa.BigInteger(), nullable=True),
        sa.CheckConstraint("role IN ('admin', 'partner')", name="ck_account_session_role"),
        **OPTIONS,
    )
    op.create_index("ix_account_sessions_owner", "account_sessions", ["role", "user_id", "created_at"])
    op.create_index("ix_account_sessions_expires_at", "account_sessions", ["expires_at"])
    op.create_table(
        "login_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("result", sa.String(24), nullable=False),
        sa.Column("device", sa.String(32), nullable=False),
        sa.Column("browser", sa.String(32), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("role IN ('admin', 'partner')", name="ck_login_event_role"),
        **OPTIONS,
    )
    op.create_index("ix_login_events_owner", "login_events", ["role", "user_id", "created_at"])
    op.create_index("ix_login_events_created_at", "login_events", ["created_at"])


def downgrade():
    op.drop_table("login_events")
    op.drop_table("account_sessions")
