"""Durable jobs and target checkpoints for partner account blocking."""

from datetime import datetime

from sqlalchemy import BigInteger, Boolean, ForeignKey, ForeignKeyConstraint, Index, Integer, String, true
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime
from app.core.timeutil import utcnow


class PartnerBanJob(Base):
    __tablename__ = "partner_ban_jobs"
    __table_args__ = (
        Index("ix_partner_ban_jobs_partner", "partner_id", "operation_id"),
        Index("ix_partner_ban_jobs_ready", "state", "ready_at"),
        MYSQL_TABLE_OPTIONS,
    )

    operation_id: Mapped[int] = mapped_column(ForeignKey("panel_operations.id"), primary_key=True)
    partner_id: Mapped[int] = mapped_column(ForeignKey("partners.id"))
    banned: Mapped[bool] = mapped_column(Boolean)
    actor_id: Mapped[int | None] = mapped_column(Integer)
    source_ban_id: Mapped[int | None] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(String(16))
    boundary: Mapped[int] = mapped_column(Integer, default=0)
    cursor: Mapped[int] = mapped_column(Integer, default=0)
    legacy: Mapped[bool] = mapped_column(Boolean, default=False)
    legacy_account_coupled: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    total: Mapped[int] = mapped_column(Integer, default=0)
    applied: Mapped[int] = mapped_column(Integer, default=0)
    unchanged: Mapped[int] = mapped_column(Integer, default=0)
    preserved: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    attention: Mapped[int] = mapped_column(Integer, default=0)
    retrying: Mapped[int] = mapped_column(Integer, default=0)
    requests: Mapped[int] = mapped_column(Integer, default=0)
    ready_at: Mapped[int] = mapped_column(BigInteger, default=0)
    last_error: Mapped[str | None] = mapped_column(String(240))
    updated_at: Mapped[datetime] = mapped_column(utc_datetime(), default=utcnow)


class PartnerBanTarget(Base):
    __tablename__ = "partner_ban_targets"
    __table_args__ = (
        Index("ix_partner_ban_targets_due", "operation_id", "state", "ready_at", "subscription_id"),
        MYSQL_TABLE_OPTIONS,
    )

    operation_id: Mapped[int] = mapped_column(ForeignKey("partner_ban_jobs.operation_id"), primary_key=True)
    # Keep an auditable ID even if the settled subscription is later deleted.
    subscription_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    panel_id: Mapped[int] = mapped_column(Integer)
    user_id: Mapped[int] = mapped_column(Integer)
    email: Mapped[str] = mapped_column(String(235))
    origin_key: Mapped[str] = mapped_column(String(64))
    destination: Mapped[str] = mapped_column(String(64))
    initial_local_banned: Mapped[bool] = mapped_column(Boolean)
    state: Mapped[str] = mapped_column(String(16), default="pending")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    ready_at: Mapped[int] = mapped_column(BigInteger, default=0)
    initial_remote_banned: Mapped[bool | None] = mapped_column(Boolean)
    remote_created_at: Mapped[str | None] = mapped_column(String(40))
    sent: Mapped[bool] = mapped_column(Boolean, default=False)
    acknowledged: Mapped[bool] = mapped_column(Boolean, default=False)
    attributed: Mapped[bool] = mapped_column(Boolean, default=False)
    review_ref: Mapped[str | None] = mapped_column(String(32))
    review_fingerprint: Mapped[str | None] = mapped_column(String(64))
    review_observed_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    review_can_unban: Mapped[bool | None] = mapped_column(Boolean)
    last_error: Mapped[str | None] = mapped_column(String(240))
    updated_at: Mapped[datetime] = mapped_column(utc_datetime(), default=utcnow)


class PartnerBanDecision(Base):
    """A manager's authorization for one freshly checked target, with its outcome."""

    __tablename__ = "partner_ban_decisions"
    __table_args__ = (
        ForeignKeyConstraint(("operation_id", "subscription_id"),
                             ("partner_ban_targets.operation_id", "partner_ban_targets.subscription_id")),
        MYSQL_TABLE_OPTIONS,
    )

    operation_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    subscription_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    review_ref: Mapped[str] = mapped_column(String(32), primary_key=True)
    actor_id: Mapped[int] = mapped_column(Integer)
    action: Mapped[str] = mapped_column(String(16))
    note: Mapped[str] = mapped_column(String(500))
    observed_at: Mapped[datetime] = mapped_column(utc_datetime())
    created_at: Mapped[datetime] = mapped_column(utc_datetime(), default=utcnow)
    outcome: Mapped[str | None] = mapped_column(String(16))
    settled_at: Mapped[datetime | None] = mapped_column(utc_datetime())


class PartnerBanPanelGate(Base):
    __tablename__ = "partner_ban_panel_gates"

    origin_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    lease_token: Mapped[str | None] = mapped_column(String(32))
    lease_until: Mapped[int] = mapped_column(BigInteger, default=0)
    next_request_at: Mapped[int] = mapped_column(BigInteger, default=0)
