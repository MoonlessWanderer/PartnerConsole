"""Persistent sessions, login history and password operations within account scope."""
import time
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.api.deps import current_admin, current_partner
from app.core.deps import get_db
from app.core.errors import AppError
from app.core.security import (check_password, ensure_session_active, hash_password, lock_account,
                               revoke_account_sessions)
from app.models.notification_state import AccountNoticeEvent
from app.models import AccountSession, AdminUser, LoginEvent, Partner

router = APIRouter(tags=["account"])


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=8, max_length=200)


class PasswordReset(BaseModel):
    new_password: str = Field(min_length=8, max_length=200)


class RevokeSessions(BaseModel):
    scope: Literal["one", "others", "all"]
    session_id: str | None = Field(default=None, min_length=32, max_length=32)


def _view(db: Session, role: str, owner, current_jti: str | None):
    now = int(time.time())
    owner_scope = (AccountSession.role == role, AccountSession.user_id == owner.id)
    active_scope = (AccountSession.revoked_at.is_(None), AccountSession.expires_at > now)
    active_count = db.scalar(select(func.count()).select_from(AccountSession).where(*owner_scope, *active_scope)) or 0
    sessions = db.scalars(select(AccountSession).where(
        *owner_scope,
        AccountSession.expires_at >= now - 30 * 86400,
    ).order_by(case((AccountSession.revoked_at.is_(None) & (AccountSession.expires_at > now), 0), else_=1),
               AccountSession.created_at.desc(), AccountSession.jti).limit(100)).all()
    # Always include the viewer's active session, even if it predates the page limit.
    if current_jti and not any(row.jti == current_jti for row in sessions):
        row = db.get(AccountSession, current_jti)
        if row and row.role == role and row.user_id == owner.id:
            sessions = [row, *sessions[:99]]
    events = db.scalars(select(LoginEvent).where(
        LoginEvent.role == role, LoginEvent.user_id == owner.id,
        LoginEvent.created_at >= now - 90 * 86400,
    ).order_by(LoginEvent.created_at.desc(), LoginEvent.id.desc()).limit(100)).all()
    session_data = [{
        "id": row.jti, "device": row.device, "browser": row.browser,
        "created_at": row.created_at, "expires_at": row.expires_at,
        "last_active_at": row.last_active_at,
        "status": "revoked" if row.revoked_at else "expired" if row.expires_at <= now else "active",
        "is_current": current_jti is not None and current_jti == row.jti,
    } for row in sessions]
    return {
        "profile": {"id": owner.id, "role": role, "username": owner.username,
                    "display_name": getattr(owner, "display_name", None)},
        "sessions": session_data,
        "active_sessions": active_count,
        "login_events": [{"id": row.id, "result": row.result, "device": row.device,
                          "browser": row.browser, "created_at": row.created_at} for row in events],
        "history_retention_days": 90,
        "session_retention_days": 30,
        "result_limit": 100,
    }


def _payload(request: Request) -> dict:
    return request.state.session_payload


def _locked_actor(db: Session, request: Request, role: str, user_id: int):
    actor = lock_account(db, role, user_id)
    if actor is None:
        raise AppError("نشست نامعتبر است", 401)
    ensure_session_active(db, _payload(request))
    if role == "partner" and actor.banned:
        raise AppError("حساب شما مسدود است", 403)
    return actor


def _partner(db: Session, partner_id: int, *, lock: bool = False):
    partner = lock_account(db, "partner", partner_id) if lock else db.get(Partner, partner_id)
    if partner is None:
        raise AppError("همکار پیدا نشد", 404)
    return partner


@router.get("/admin/account/security")
def admin_security(request: Request, db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    return _view(db, "admin", admin, _payload(request)["jti"])


@router.get("/partner/account/security")
def partner_security(request: Request, db: Session = Depends(get_db), partner: Partner = Depends(current_partner)):
    return _view(db, "partner", partner, _payload(request)["jti"])


@router.get("/admin/partners/{partner_id}/security")
def managed_security(partner_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    return _view(db, "partner", _partner(db, partner_id), None)


def _change_password(db: Session, request: Request, role: str, user_id: int, body: PasswordChange):
    owner = _locked_actor(db, request, role, user_id)
    if not check_password(body.current_password, owner.password_hash):
        raise AppError("رمز فعلی نادرست است", 400)
    if role == "admin" and (len(body.new_password) < 12 or body.new_password in ("admin12345", owner.username)):
        raise AppError("رمز مدیر باید ۱۲ تا ۲۰۰ نویسه و غیرپیش‌فرض باشد")
    owner.password_hash = hash_password(body.new_password)
    count = revoke_account_sessions(db, role, user_id)
    db.add(AccountNoticeEvent(role=role, owner_id=user_id, kind="password_changed"))
    db.commit()
    return {"ok": True, "revoked": count, "reauthenticate": True}


@router.post("/admin/account/password")
def admin_change_password(body: PasswordChange, request: Request, db: Session = Depends(get_db),
                          admin: AdminUser = Depends(current_admin)):
    return _change_password(db, request, "admin", admin.id, body)


@router.post("/partner/account/password")
def partner_change_password(body: PasswordChange, request: Request, db: Session = Depends(get_db),
                            partner: Partner = Depends(current_partner)):
    return _change_password(db, request, "partner", partner.id, body)


@router.post("/admin/partners/{partner_id}/security/password")
def reset_partner_password(partner_id: int, body: PasswordReset, request: Request, db: Session = Depends(get_db),
                           admin: AdminUser = Depends(current_admin)):
    _locked_actor(db, request, "admin", admin.id)
    partner = _partner(db, partner_id, lock=True)
    partner.password_hash = hash_password(body.new_password)
    count = revoke_account_sessions(db, "partner", partner.id)
    db.add(AccountNoticeEvent(role="partner", owner_id=partner.id, kind="password_reset"))
    db.commit()
    return {"ok": True, "revoked": count, "reauthenticate": False}


def _revoke(db: Session, role: str, user_id: int, current_jti: str | None, body: RevokeSessions):
    if body.scope == "one":
        if body.session_id is None:
            raise AppError("نشست مورد نظر را انتخاب کنید")
        row = db.get(AccountSession, body.session_id)
        if row is None or row.role != role or row.user_id != user_id:
            raise AppError("نشست پیدا نشد", 404)
        count = revoke_account_sessions(db, role, user_id, only_jti=body.session_id)
    else:
        if body.session_id is not None or (current_jti is None and body.scope != "all") \
                or (current_jti is not None and body.scope != "others"):
            raise AppError("دامنهٔ ابطال نشست نامعتبر است")
        count = revoke_account_sessions(db, role, user_id, except_jti=current_jti)
    db.commit()
    return {"ok": True, "revoked": count,
            "reauthenticate": current_jti is not None and body.session_id == current_jti}


@router.post("/admin/account/sessions/revoke")
def admin_revoke_sessions(body: RevokeSessions, request: Request, db: Session = Depends(get_db),
                          admin: AdminUser = Depends(current_admin)):
    _locked_actor(db, request, "admin", admin.id)
    return _revoke(db, "admin", admin.id, _payload(request)["jti"], body)


@router.post("/partner/account/sessions/revoke")
def partner_revoke_sessions(body: RevokeSessions, request: Request, db: Session = Depends(get_db),
                            partner: Partner = Depends(current_partner)):
    _locked_actor(db, request, "partner", partner.id)
    return _revoke(db, "partner", partner.id, _payload(request)["jti"], body)


@router.post("/admin/partners/{partner_id}/security/sessions/revoke")
def managed_revoke_sessions(partner_id: int, body: RevokeSessions, request: Request, db: Session = Depends(get_db),
                            admin: AdminUser = Depends(current_admin)):
    _locked_actor(db, request, "admin", admin.id)
    _partner(db, partner_id, lock=True)
    return _revoke(db, "partner", partner_id, None, body)
