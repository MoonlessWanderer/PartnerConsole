from datetime import datetime

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.db_types import MYSQL_TABLE_OPTIONS, utc_datetime


class PresenceCache(Base):
    __tablename__ = "presence_cache"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    panel_id: Mapped[int | None] = mapped_column(Integer)
    panel_origin: Mapped[str | None] = mapped_column(String(300))
    source_observed_ms: Mapped[int | None] = mapped_column(BigInteger)
    collected_ms: Mapped[int | None] = mapped_column(BigInteger)
    lease_token: Mapped[str | None] = mapped_column(String(32))
    lease_until_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class PresenceObservation(Base):
    __tablename__ = "presence_observations"
    __table_args__ = (
        Index("ix_presence_observations_owner_active", "snapshot_ms", "partner_id", "active"),
        MYSQL_TABLE_OPTIONS,
    )

    snapshot_ms: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    subscription_id: Mapped[int] = mapped_column(ForeignKey("subscriptions.id", ondelete="CASCADE"), primary_key=True)
    partner_id: Mapped[int] = mapped_column(Integer)
    product_id: Mapped[int] = mapped_column(Integer)
    v2_user_id: Mapped[int] = mapped_column(Integer)
    username: Mapped[str] = mapped_column(String(32))
    subscription_created_at: Mapped[datetime] = mapped_column(utc_datetime())
    active: Mapped[bool] = mapped_column(Boolean)
