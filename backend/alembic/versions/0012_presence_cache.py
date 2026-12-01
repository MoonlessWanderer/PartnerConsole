"""Persist the scoped active-connection snapshot and its collector lease."""

import sqlalchemy as sa
from alembic import op

from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime

revision = "0012_presence_cache"
down_revision = "0011_partner_ban_review"
branch_labels = None
depends_on = None


def upgrade():
    cache = op.create_table(
        "presence_cache",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("panel_id", sa.Integer()),
        sa.Column("panel_origin", sa.String(300)),
        sa.Column("source_observed_ms", sa.BigInteger()),
        sa.Column("collected_ms", sa.BigInteger()),
        sa.Column("lease_token", sa.String(32)),
        sa.Column("lease_until_ms", sa.BigInteger(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )
    op.bulk_insert(cache, [{"id": 1, "lease_until_ms": 0}])
    op.create_table(
        "presence_observations",
        sa.Column("snapshot_ms", sa.BigInteger(), primary_key=True),
        sa.Column("subscription_id", sa.Integer(), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("partner_id", sa.Integer(), nullable=False),
        sa.Column("product_id", sa.Integer(), nullable=False),
        sa.Column("v2_user_id", sa.Integer(), nullable=False),
        sa.Column("username", sa.String(32), nullable=False),
        sa.Column("subscription_created_at", utc_datetime(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_presence_observations_owner_active", "presence_observations",
                    ["snapshot_ms", "partner_id", "active"])


def downgrade():
    op.drop_table("presence_observations")
    op.drop_table("presence_cache")
