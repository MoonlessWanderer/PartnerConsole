from datetime import datetime

from sqlalchemy import Integer, String, Index
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.db_types import utc_datetime, MYSQL_TABLE_OPTIONS
from app.core.timeutil import utcnow


class NotificationRead(Base):
    """Read markers for deterministic, durable operation/ledger event IDs.

    The source events themselves remain in their existing journals; there is no
    second financial event stream, and opening the center never creates copies.
    """

    __tablename__ = "notification_reads"

    role: Mapped[str] = mapped_column(String(16), primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    event_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    read_at: Mapped[datetime] = mapped_column(utc_datetime(), default=utcnow)


class AccountNoticeEvent(Base):
    """Actual account-security changes, deliberately excluding secrets and device identifiers."""

    __tablename__ = "account_notice_events"
    __table_args__ = (Index("ix_account_notice_events_owner", "role", "owner_id", "created_at"), MYSQL_TABLE_OPTIONS)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    created_at: Mapped[datetime] = mapped_column(utc_datetime(), default=utcnow, nullable=False)
