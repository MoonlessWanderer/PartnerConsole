"""Separate account access from existing subscription jobs."""

import sqlalchemy as sa
from alembic import op

revision = "0013_split_blocking"
down_revision = "0012_presence_cache"
branch_labels = None
depends_on = None


def upgrade():
    # All existing jobs retain their original flags, source and checkpoints.
    # The worker leaves account access as recorded at cutover or subsequently set by the admin.
    op.add_column("partner_ban_jobs", sa.Column(
        "legacy_account_coupled", sa.Boolean(), server_default=sa.true(), nullable=False,
    ))


def downgrade():
    raise RuntimeError("Older workers can alter account access while completing subscription jobs")
