from collections.abc import Generator

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import SessionLocal, use_sqlite_read_transaction
from app.core.errors import AppError
from app.core.security import decode_token, ensure_api_allowed, ensure_session_active, record_session_activity
from app.models import AdminUser, Partner


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _bearer(request: Request) -> str:
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise AppError("وارد نشده‌اید", 401)
    token = header.split(" ", 1)[1].strip()
    if not token:
        raise AppError("وارد نشده‌اید", 401)
    return token


def writes_on_get(endpoint):
    """Keep a writer transaction for GET handlers that persist changes."""
    endpoint.writes_on_get = True
    return endpoint


def _finish_auth_transaction(request: Request, db: Session, payload: dict) -> None:
    # The rate check has committed activity and counters. For a SQLite read,
    # recheck revocation in the same deferred transaction as the route.
    endpoint = request.scope.get("endpoint")
    read_request = request.method in {"GET", "HEAD"} and not getattr(endpoint, "writes_on_get", False)
    sqlite_read = read_request and use_sqlite_read_transaction(db)
    ensure_session_active(db, payload)
    if not sqlite_read:
        db.commit()  # close the authorization transaction before route/network work


def get_current_admin(request: Request, db: Session) -> AdminUser:
    try:
        payload = decode_token(_bearer(request), "admin")
        admin_id = int(payload["sub"])
    except (ValueError, KeyError) as exc:
        raise AppError("نشست نامعتبر است", 401) from exc
    session = ensure_session_active(db, payload)
    admin = db.get(AdminUser, admin_id)
    if admin is None:
        raise AppError("نشست نامعتبر است", 401)
    if not request.url.path.endswith("/auth/logout"):
        record_session_activity(db, session)
        ensure_api_allowed("admin", admin_id, db)
        _finish_auth_transaction(request, db, payload)
    request.state.session_payload = payload
    return admin


def get_current_partner(request: Request, db: Session) -> Partner:
    try:
        payload = decode_token(_bearer(request), "partner")
        partner_id = int(payload["sub"])
    except (ValueError, KeyError) as exc:
        raise AppError("نشست نامعتبر است", 401) from exc
    session = ensure_session_active(db, payload)
    partner = db.scalar(select(Partner).where(Partner.id == partner_id))
    if partner is None:
        raise AppError("نشست نامعتبر است", 401)
    if partner.banned and not request.url.path.endswith("/auth/logout"):
        raise AppError("حساب شما مسدود است", 403)
    if not request.url.path.endswith("/auth/logout"):
        record_session_activity(db, session)
        ensure_api_allowed("partner", partner_id, db)
        _finish_auth_transaction(request, db, payload)
    request.state.session_payload = payload
    return partner
