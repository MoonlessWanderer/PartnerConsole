import hashlib
import hmac
import secrets
import json
import time
from datetime import datetime, timedelta, timezone

import jwt
from sqlalchemy import case, delete, select, update

from app.core.config import settings
from app.core.errors import AppError
from app.models import AccountSession, AdminUser, LoginEvent, LoginThrottle, Partner, RevokedToken

_DUMMY_HASH: str | None = None
_LOGIN_WINDOW = 600
_LOGIN_LIMIT = 8
_ACTIVITY_INTERVAL = 300
_HISTORY_RETENTION = 90 * 86400
_SESSION_RETENTION = 30 * 86400


def hash_password(password: str) -> str:
    rounds = 200_000
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), rounds)
    return f"pbkdf2_sha256${rounds}${salt}${digest.hex()}"


def _dummy_hash() -> str:
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password("not-a-real-password")
    return _DUMMY_HASH


def verify_password(password: str, encoded: str) -> bool:
    try:
        algo, rounds, salt, hexhash = encoded.split("$", 3)
        rounds_i = int(rounds)
        if algo != "pbkdf2_sha256" or rounds_i < 100_000 or rounds_i > 500_000:
            return False
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), rounds_i)
        return hmac.compare_digest(digest.hex(), hexhash)
    except Exception:
        return False


def check_password(password: str, encoded: str | None) -> bool:
    return verify_password(password, encoded or _dummy_hash()) and encoded is not None


def login_key(ip: str, username: str, role: str) -> str:
    return json.dumps([role, ip, username.strip().lower()])


def _insert(db, model):
    if db.get_bind().dialect.name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    elif db.get_bind().dialect.name == "mysql":
        from sqlalchemy.dialects.mysql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    return insert(model)


def _bucket(*parts) -> str:
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


def _reserve_bucket(db, bucket: str, limit: int, window: int, now: int) -> bool:
    if db.get_bind().dialect.name == "mysql":
        # The no-op upsert creates or exclusively locks the bucket until the
        # checkpoint commits. Never use INSERT IGNORE: other errors must surface.
        stmt = _insert(db, LoginThrottle).values(key=bucket, attempts=0, reset_at=now + window)
        db.execute(stmt.on_duplicate_key_update(key=LoginThrottle.key))
        result = db.execute(
            update(LoginThrottle)
            .where(LoginThrottle.key == bucket,
                   (LoginThrottle.reset_at <= now) | (LoginThrottle.attempts < limit))
            .values(
                attempts=case((LoginThrottle.reset_at <= now, 1), else_=LoginThrottle.attempts + 1),
                reset_at=case((LoginThrottle.reset_at <= now, now + window), else_=LoginThrottle.reset_at),
            ).execution_options(synchronize_session=False)
        )
        # Accepted reservations always change a value; denied ones match no row.
        return result.rowcount == 1
    stmt = _insert(db, LoginThrottle).values(key=bucket, attempts=1, reset_at=now + window)
    stmt = stmt.on_conflict_do_update(
        index_elements=[LoginThrottle.key],
        set_={
            "attempts": case((LoginThrottle.reset_at <= now, 1), else_=LoginThrottle.attempts + 1),
            "reset_at": case((LoginThrottle.reset_at <= now, now + window), else_=LoginThrottle.reset_at),
        },
        where=(LoginThrottle.reset_at <= now) | (LoginThrottle.attempts < limit),
    ).returning(LoginThrottle.key)
    return db.scalar(stmt) is not None


def ensure_login_allowed(key: str, db) -> None:
    """Reserve attempts atomically *before* password verification, across workers.

    A failed HTTP request rolls back its request session, so this security
    checkpoint deliberately commits before authentication work begins.
    Only login routes call it, before any business mutation.
    """
    role, ip, username = json.loads(key)
    now = int(time.time())
    db.execute(delete(LoginThrottle).where(LoginThrottle.reset_at <= now))
    db.execute(delete(RevokedToken).where(RevokedToken.expires_at <= now))
    for bucket, limit in ((_bucket("ip", role, ip), 40), (_bucket("account", role, username), _LOGIN_LIMIT)):
        if not _reserve_bucket(db, bucket, limit, _LOGIN_WINDOW, now):
            db.commit()
            raise AppError("تلاش‌های ورود زیاد است. چند دقیقه بعد دوباره امتحان کنید", 429)
    db.commit()


def ensure_api_allowed(role: str, user_id: int, db) -> None:
    """Account quota spans tokens/workers; checked before route side effects."""
    allowed = _reserve_bucket(db, _bucket("api", role, user_id),
                              settings.api_rate_limit_per_minute, 60, int(time.time()))
    db.commit()
    if not allowed:
        raise AppError("تعداد درخواست‌ها زیاد است؛ یک دقیقه بعد دوباره تلاش کنید", 429)


def clear_login_failures(key: str, db, *, commit: bool = True) -> None:
    role, _ip, username = json.loads(key)
    db.execute(delete(LoginThrottle).where(LoginThrottle.key == _bucket("account", role, username)))
    if commit:
        db.commit()


def revoke_token(token: str, role: str, db) -> None:
    payload = decode_token(token, role)
    # Coordinate with password changes and the final financial consent check.
    lock_account(db, role, int(payload["sub"]))
    _revoke_jti(db, payload["jti"], int(payload["exp"]))
    db.commit()


def _revoke_jti(db, jti: str, expires_at: int) -> None:
    db.execute(update(AccountSession).where(
        AccountSession.jti == jti, AccountSession.revoked_at.is_(None),
    ).values(revoked_at=int(time.time())))
    stmt = _insert(db, RevokedToken).values(jti=jti, expires_at=expires_at)
    if db.get_bind().dialect.name == "mysql":
        db.execute(stmt.on_duplicate_key_update(jti=RevokedToken.jti))
    else:
        db.execute(stmt.on_conflict_do_nothing(index_elements=[RevokedToken.jti]))


def lock_account(db, role: str, user_id: int):
    model = AdminUser if role == "admin" else Partner
    return db.scalar(select(model).where(model.id == user_id).with_for_update()
                     .execution_options(populate_existing=True))


def _active_session(db, *, role: str, user_id: int, jti: str) -> AccountSession | None:
    row = db.get(AccountSession, jti, populate_existing=True)
    if (row is not None and row.role == role and row.user_id == user_id
            and row.revoked_at is None and row.expires_at > int(time.time())
            and db.get(RevokedToken, jti, populate_existing=True) is None):
        return row
    return None


def session_is_active(db, *, role: str, user_id: int, jti: str) -> bool:
    return _active_session(db, role=role, user_id=user_id, jti=jti) is not None


def ensure_session_active(db, payload: dict) -> AccountSession:
    row = _active_session(db, role=payload["role"], user_id=int(payload["sub"]), jti=payload["jti"])
    if row is None:
        raise AppError("نشست نامعتبر است", 401)
    return row


def record_session_activity(db, row: AccountSession) -> None:
    now = int(time.time())
    if row.last_active_at > now - _ACTIVITY_INTERVAL:
        return
    db.execute(update(AccountSession).where(
        AccountSession.jti == row.jti, AccountSession.revoked_at.is_(None),
        AccountSession.last_active_at <= now - _ACTIVITY_INTERVAL,
    ).values(last_active_at=now).execution_options(synchronize_session=False))


def revoke_account_sessions(db, role: str, user_id: int, *, except_jti: str | None = None,
                            only_jti: str | None = None) -> int:
    """Caller holds the owner row lock; session and legacy revocation rows commit together."""
    query = select(AccountSession).where(
        AccountSession.role == role, AccountSession.user_id == user_id,
        AccountSession.revoked_at.is_(None), AccountSession.expires_at > int(time.time()),
    )
    if except_jti is not None:
        query = query.where(AccountSession.jti != except_jti)
    if only_jti is not None:
        query = query.where(AccountSession.jti == only_jti)
    rows = db.scalars(query.with_for_update()).all()
    for row in rows:
        _revoke_jti(db, row.jti, row.expires_at)
    return len(rows)


def device_info(user_agent: str) -> tuple[str, str]:
    """Allowlisted approximate labels only; never retain raw request headers."""
    agent = user_agent[:512].lower()
    if "ipad" in agent or "tablet" in agent:
        device = "tablet"
    elif "mobile" in agent or "iphone" in agent or "android" in agent:
        device = "mobile"
    elif any(marker in agent for marker in ("windows", "macintosh", "x11", "linux")):
        device = "desktop"
    else:
        device = "unknown"
    browser = "unknown"
    for marker, label in (("edg", "Edge"), ("opr/", "Opera"), ("firefox/", "Firefox"),
                          ("fxios/", "Firefox"), ("chrome/", "Chrome"), ("crios/", "Chrome"),
                          ("safari/", "Safari")):
        if marker in agent:
            browser = label
            break
    return device, browser


def record_login_event(db, role: str, user_id: int | None, result: str, user_agent: str) -> None:
    now = int(time.time())
    # Login is an existing checkpoint, not a new background/polling workflow.
    db.execute(delete(LoginEvent).where(LoginEvent.created_at < now - _HISTORY_RETENTION))
    db.execute(delete(AccountSession).where(AccountSession.expires_at < now - _SESSION_RETENTION))
    device, browser = device_info(user_agent)
    db.add(LoginEvent(role=role, user_id=user_id, result=result, device=device,
                      browser=browser, created_at=now))


def create_account_session(db, role: str, user_id: int, username: str, user_agent: str = "") -> str:
    token = create_token(role, user_id, username)
    payload = decode_token(token, role)
    device, browser = device_info(user_agent)
    db.add(AccountSession(jti=payload["jti"], role=role, user_id=user_id,
                          device=device, browser=browser, created_at=int(payload["iat"]),
                          expires_at=int(payload["exp"]), last_active_at=int(payload["iat"])))
    record_login_event(db, role, user_id, "success", user_agent)
    return token


def authenticate_account(db, role: str, username: str, password: str, ip: str, user_agent: str):
    """Bind verified credentials to a durable session before delivering a token."""
    model = AdminUser if role == "admin" else Partner
    key = login_key(ip, username, role)
    try:
        ensure_login_allowed(key, db)
    except AppError:
        owner = db.scalar(select(model.id).where(model.username == username.strip()))
        record_login_event(db, role, owner, "rate_limited", user_agent)
        db.commit()
        raise
    account = db.scalar(select(model).where(model.username == username.strip()))
    account_id = account.id if account is not None else None
    stored_hash = account.password_hash if account is not None else None
    db.commit()  # release SQLite before the expensive password hash
    if not check_password(password, stored_hash):
        record_login_event(db, role, account_id, "invalid_credentials", user_agent)
        db.commit()
        raise AppError("نام کاربری یا رمز نادرست است", 401)
    # A verified old password must not create a session after a concurrent reset.
    account = lock_account(db, role, account_id)
    if account is None or account.password_hash != stored_hash or account.username != username.strip():
        record_login_event(db, role, account_id, "invalid_credentials", user_agent)
        db.commit()
        raise AppError("نام کاربری یا رمز نادرست است", 401)
    if role == "partner" and account.banned:
        record_login_event(db, role, account_id, "blocked", user_agent)
        db.commit()
        raise AppError("حساب شما مسدود است", 403)
    clear_login_failures(key, db, commit=False)
    token = create_account_session(db, role, account.id, account.username, user_agent)
    db.commit()
    return account, token


def create_token(role: str, user_id: int, username: str) -> str:
    payload = {
        "sub": str(user_id),
        "username": username,
        "role": role,
        "jti": secrets.token_hex(16),
        "iat": datetime.now(timezone.utc),
        "exp": datetime.now(timezone.utc) + timedelta(minutes=settings.access_token_expire_minutes),
    }
    return jwt.encode(payload, _jwt_key(role), algorithm="HS256")


def decode_token(token: str, role: str) -> dict:
    try:
        payload = jwt.decode(token, _jwt_key(role), algorithms=["HS256"],
                             options={"require": ["exp", "iat", "sub", "role", "jti"]})
    except jwt.PyJWTError as exc:
        raise ValueError("invalid") from exc
    if payload.get("role") != role:
        raise ValueError("role")
    if not isinstance(payload["jti"], str) or len(payload["jti"]) != 32:
        raise ValueError("jti")
    return payload


def _jwt_key(role: str) -> str:
    raw = settings.jwt_secret_for(role)
    return hashlib.sha256(raw.encode()).hexdigest()
