"""Record exact-target decisions for ambiguous partner-ban ownership."""

import sqlalchemy as sa
from alembic import context, op

from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime

revision = "0011_partner_ban_review"
down_revision = "0010_partner_ban_jobs"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("partner_ban_jobs", sa.Column("preserved", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("partner_ban_targets", sa.Column("review_ref", sa.String(32)))
    op.add_column("partner_ban_targets", sa.Column("review_fingerprint", sa.String(64)))
    op.add_column("partner_ban_targets", sa.Column("review_observed_at", utc_datetime()))
    op.add_column("partner_ban_targets", sa.Column("review_can_unban", sa.Boolean()))
    op.create_table(
        "partner_ban_decisions",
        sa.Column("operation_id", sa.Integer(), primary_key=True),
        sa.Column("subscription_id", sa.Integer(), primary_key=True),
        sa.Column("review_ref", sa.String(32), primary_key=True),
        sa.Column("actor_id", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("note", sa.String(500), nullable=False),
        sa.Column("observed_at", utc_datetime(), nullable=False),
        sa.Column("created_at", utc_datetime(), nullable=False),
        sa.Column("outcome", sa.String(16)),
        sa.Column("settled_at", utc_datetime()),
        sa.ForeignKeyConstraint(("operation_id", "subscription_id"),
                                ("partner_ban_targets.operation_id", "partner_ban_targets.subscription_id")),
        **MYSQL_TABLE_OPTIONS,
    )


def downgrade():
    if context.is_offline_mode():
        raise RuntimeError("Offline downgrade cannot verify the partner ban decision history.")
    bind = op.get_bind()
    if bind.scalar(sa.text("SELECT 1 FROM partner_ban_decisions LIMIT 1")) is not None:
        raise RuntimeError("Partner ban decisions must be preserved. Restore a compatible backup.")
    if bind.scalar(sa.text("SELECT 1 FROM partner_ban_jobs LIMIT 1")) is not None:
        raise RuntimeError("Partner ban job history must be preserved. Restore a compatible backup.")
    op.drop_table("partner_ban_decisions")
    for column in ("review_ref", "review_fingerprint", "review_observed_at", "review_can_unban"):
        op.drop_column("partner_ban_targets", column)
    op.drop_column("partner_ban_jobs", "preserved")
