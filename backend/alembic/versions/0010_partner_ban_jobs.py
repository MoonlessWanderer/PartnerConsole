"""Persist independent partner ban jobs and target checkpoints."""

import sqlalchemy as sa
from alembic import context, op

from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime

revision = "0010_partner_ban_jobs"
down_revision = "0009_account_notices"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("panel_operations") as batch:
        batch.alter_column("product_id", existing_type=sa.Integer(), nullable=True)

    op.create_table(
        "partner_ban_jobs",
        sa.Column("operation_id", sa.Integer(), sa.ForeignKey("panel_operations.id"), primary_key=True),
        sa.Column("partner_id", sa.Integer(), sa.ForeignKey("partners.id"), nullable=False),
        sa.Column("banned", sa.Boolean(), nullable=False),
        sa.Column("actor_id", sa.Integer()),
        sa.Column("source_ban_id", sa.Integer()),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("boundary", sa.Integer(), nullable=False),
        sa.Column("cursor", sa.Integer(), nullable=False),
        sa.Column("legacy", sa.Boolean(), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("applied", sa.Integer(), nullable=False),
        sa.Column("unchanged", sa.Integer(), nullable=False),
        sa.Column("attention", sa.Integer(), nullable=False),
        sa.Column("retrying", sa.Integer(), nullable=False),
        sa.Column("requests", sa.Integer(), nullable=False),
        sa.Column("ready_at", sa.BigInteger(), nullable=False),
        sa.Column("last_error", sa.String(240)),
        sa.Column("updated_at", utc_datetime(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_partner_ban_jobs_partner", "partner_ban_jobs", ["partner_id", "operation_id"])
    op.create_index("ix_partner_ban_jobs_ready", "partner_ban_jobs", ["state", "ready_at"])

    op.create_table(
        "partner_ban_targets",
        sa.Column("operation_id", sa.Integer(), sa.ForeignKey("partner_ban_jobs.operation_id"), primary_key=True),
        sa.Column("subscription_id", sa.Integer(), primary_key=True),
        sa.Column("panel_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("email", sa.String(235), nullable=False),
        sa.Column("origin_key", sa.String(64), nullable=False),
        sa.Column("destination", sa.String(64), nullable=False),
        sa.Column("initial_local_banned", sa.Boolean(), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("ready_at", sa.BigInteger(), nullable=False),
        sa.Column("initial_remote_banned", sa.Boolean()),
        sa.Column("remote_created_at", sa.String(40)),
        sa.Column("sent", sa.Boolean(), nullable=False),
        sa.Column("acknowledged", sa.Boolean(), nullable=False),
        sa.Column("attributed", sa.Boolean(), nullable=False),
        sa.Column("last_error", sa.String(240)),
        sa.Column("updated_at", utc_datetime(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_partner_ban_targets_due", "partner_ban_targets",
                    ["operation_id", "state", "ready_at", "subscription_id"])

    op.create_table(
        "partner_ban_panel_gates",
        sa.Column("origin_key", sa.String(64), primary_key=True),
        sa.Column("lease_token", sa.String(32)),
        sa.Column("lease_until", sa.BigInteger(), nullable=False),
        sa.Column("next_request_at", sa.BigInteger(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )


def downgrade():
    if context.is_offline_mode():
        raise RuntimeError("Offline downgrade cannot verify the partner ban job history.")
    bind = op.get_bind()
    if bind.scalar(sa.text("SELECT 1 FROM partner_ban_jobs LIMIT 1")) is not None:
        raise RuntimeError("Partner ban job history must be preserved. Restore a compatible backup.")
    op.drop_table("partner_ban_panel_gates")
    op.drop_table("partner_ban_targets")
    op.drop_table("partner_ban_jobs")
    with op.batch_alter_table("panel_operations") as batch:
        batch.alter_column("product_id", existing_type=sa.Integer(), nullable=False)
