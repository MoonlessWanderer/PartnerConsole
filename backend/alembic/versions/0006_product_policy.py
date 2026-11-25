"""Add product policy, shared partner rates/access, presets, and profile fields.

Existing products keep unrestricted access and the original permissions.
No balances, subscription identities, historical operations or ledgers change.
"""
from alembic import op
import sqlalchemy as sa

from app.core.db_types import MYSQL_TABLE_OPTIONS, money_integer

revision = "0006_product_policy"
down_revision = "0005_security_state"
branch_labels = None
depends_on = None

PERMISSIONS = (
    "allow_create", "allow_increase_gb", "allow_increase_days", "allow_decrease_gb",
    "allow_decrease_days", "allow_delete", "allow_reset_traffic", "allow_reset_link",
    "allow_ban", "allow_unban",
)


def upgrade():
    for column in (
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        sa.Column("min_order_gb", sa.Numeric(18, 6), nullable=True),
        sa.Column("max_order_gb", sa.Numeric(18, 6), nullable=True),
        sa.Column("min_order_days", sa.Integer(), nullable=True),
        sa.Column("max_order_days", sa.Integer(), nullable=True),
        sa.Column("purchase_access", sa.String(16), nullable=False, server_default="all"),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("policy_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
    ):
        op.add_column("products", column)
    for permission in PERMISSIONS:
        op.add_column("products", sa.Column(permission, sa.Boolean(), nullable=False, server_default=sa.text("1")))
    for column in (
        sa.Column("display_name", sa.String(120), nullable=True),
        sa.Column("admin_note", sa.Text(), nullable=True),
        sa.Column("sales_suspended", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
    ):
        op.add_column("partners", column)
    op.create_table(
        "partner_product_policies",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("partner_id", sa.Integer(), sa.ForeignKey("partners.id"), nullable=False),
        sa.Column("product_id", sa.Integer(), sa.ForeignKey("products.id"), nullable=False),
        sa.Column("purchase_allowed", sa.Boolean(), nullable=True),
        sa.Column("price_per_gb", money_integer(), nullable=True),
        sa.Column("price_per_day", money_integer(), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.UniqueConstraint("partner_id", "product_id", name="uq_partner_product_policy"),
        sa.CheckConstraint("price_per_gb IS NULL OR price_per_gb >= 0", name="ck_policy_gb_price_nonneg"),
        sa.CheckConstraint("price_per_day IS NULL OR price_per_day >= 0", name="ck_policy_day_price_nonneg"),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_partner_product_policies_partner_id", "partner_product_policies", ["partner_id"])
    op.create_index("ix_partner_product_policies_product_id", "partner_product_policies", ["product_id"])
    op.create_table(
        "order_presets",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("product_id", sa.Integer(), sa.ForeignKey("products.id"), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("traffic_cap_gb", sa.Numeric(18, 6), nullable=False),
        sa.Column("days", sa.Integer(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("1")),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.CheckConstraint("traffic_cap_gb >= 1", name="ck_preset_cap_min"),
        sa.CheckConstraint("days > 0", name="ck_preset_days_min"),
        **MYSQL_TABLE_OPTIONS,
    )
    op.create_index("ix_order_presets_product_id", "order_presets", ["product_id"])
    op.add_column("wallet_ledgers", sa.Column("consent_ref", sa.String(32), nullable=True))
    op.create_index("ix_wallet_ledgers_consent_ref", "wallet_ledgers", ["consent_ref"], unique=True)


def downgrade():
    op.drop_index("ix_wallet_ledgers_consent_ref", table_name="wallet_ledgers")
    op.drop_column("wallet_ledgers", "consent_ref")
    op.drop_table("order_presets")
    op.drop_table("partner_product_policies")
    for field in ("version", "sales_suspended", "admin_note", "display_name"):
        op.drop_column("partners", field)
    for field in (*PERMISSIONS, "policy_version", "version", "purchase_access", "max_order_days", "min_order_days",
                  "max_order_gb", "min_order_gb", "archived", "description"):
        op.drop_column("products", field)
