"""Small durable security state, separate from wallet and panel operations."""
from sqlalchemy import BigInteger, CheckConstraint, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class LoginThrottle(Base):
    __tablename__ = "login_throttles"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False)
    reset_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)


class RevokedToken(Base):
    __tablename__ = "revoked_tokens"

    jti: Mapped[str] = mapped_column(String(32), primary_key=True)
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)


class AccountSession(Base):
    """Durable JWT identity, never the bearer token itself."""

    __tablename__ = "account_sessions"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'partner')", name="ck_account_session_role"),
        Index("ix_account_sessions_owner", "role", "user_id", "created_at"),
        Base.__table_args__,
    )

    jti: Mapped[str] = mapped_column(String(32), primary_key=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    user_id: Mapped[int] = mapped_column(Integer, nullable=False)
    device: Mapped[str] = mapped_column(String(32), nullable=False)
    browser: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[int] = mapped_column(BigInteger, nullable=False)
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    last_active_at: Mapped[int] = mapped_column(BigInteger, nullable=False)
    revoked_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)


class LoginEvent(Base):
    """Only actual attempts; no passwords, bearer values, raw USER_AGENT or IP."""

    __tablename__ = "login_events"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'partner')", name="ck_login_event_role"),
        Index("ix_login_events_owner", "role", "user_id", "created_at"),
        Base.__table_args__,
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    user_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    result: Mapped[str] = mapped_column(String(24), nullable=False)
    device: Mapped[str] = mapped_column(String(32), nullable=False)
    browser: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
