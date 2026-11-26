"""Accept partner blocking intents and expose their durable checkpoints."""

import json
import re
import time
from datetime import datetime, timezone

from sqlalchemy import func, select, update

from app.core.errors import AppError
from app.core.timeutil import utcnow
from app.models import Panel, PanelOperation, Partner, PartnerBanDecision, PartnerBanJob, PartnerBanTarget, Product, Subscription

ACTIVE = ("pending", "attention")
BUSY = "عملیات مسدودی اشتراک‌ها ناتمام است؛ ابتدا همان عملیات را ادامه دهید"
LEGACY_ERROR = "هویت یا پیشرفت عملیات قدیمی قابل تأیید نیست"
MODE_REQUIRED = "برای ثبت ایمن تغییر مسدودی، صفحه را تازه‌سازی کرده و وضعیت عملیات را بررسی کنید."
REVIEW_CHANGED = "مشاهدهٔ اشتراک تغییر کرده است. وضعیت فعلی را دوباره بررسی کنید."


class BanConflict(AppError):
    def __init__(self, job):
        super().__init__(BUSY, 409)
        self.job = job


def _iso(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat() if value.tzinfo is None else value.isoformat()


def now_ms():
    return time.time_ns() // 1_000_000


def pending_batch(db, partner_id):
    return db.scalar(select(PanelOperation.id).where(
        PanelOperation.partner_id == partner_id,
        PanelOperation.kind == "partner_ban",
        PanelOperation.status.in_(ACTIVE),
    ).limit(1))


def ensure_no_partner_ban(db, partner_id):
    if pending_batch(db, partner_id) is not None:
        raise AppError(BUSY, 409)


def _legacy_payload(op):
    try:
        data = json.loads(op.payload)
        if not isinstance(data, dict) or type(data["banned"]) is not bool:
            return {}
        return data
    except (KeyError, ValueError, TypeError, RecursionError):
        return {}


def _legacy_view(db, operation_id):
    return db.execute(select(
        PanelOperation.id, PanelOperation.partner_id, PanelOperation.status, PanelOperation.updated_at,
        func.substr(PanelOperation.payload, 1, 64).label("prefix"),
    ).where(PanelOperation.id == operation_id, PanelOperation.kind == "partner_ban")).one_or_none()


def _legacy_direction(op):
    # The legacy writer always wrote the banned key first. Read a bounded
    # prefix here; full validation belongs to the importer.
    match = re.match(r'\s*\{\s*"banned"\s*:\s*(true|false)\s*[,}]', op.prefix)
    return match[1] == "true" if match else None


def job_view(job, op):
    if job is None:
        banned = _legacy_direction(op)
        direction = "ban" if banned is True else "unban" if banned is False else None
        return {
            "id": op.id, "partner_id": op.partner_id, "direction": direction,
            "state": "attention" if op.status == "attention" or direction is None else
                     "completed" if op.status == "completed" else "discovering",
            "total": None, "applied": 0, "unchanged": 0, "attention": 0, "retrying": 0,
            "preserved": 0,
            "requests": 0, "updated_at": _iso(op.updated_at), "next_attempt_at": None,
            "legacy_account_coupled": True,
            "last_error": LEGACY_ERROR if direction is None else None, "can_retry": False,
        }
    return {
        "id": job.operation_id,
        "partner_id": job.partner_id,
        "direction": "ban" if job.banned else "unban",
        "state": job.state,
        "total": job.total if job.state != "discovering" else None,
        "applied": job.applied,
        "unchanged": job.unchanged,
        "preserved": job.preserved,
        "attention": job.attention,
        "retrying": job.retrying,
        "requests": job.requests,
        "legacy_account_coupled": job.legacy_account_coupled,
        "updated_at": _iso(job.updated_at),
        "next_attempt_at": _iso(datetime.fromtimestamp(job.ready_at / 1000, timezone.utc))
            if job.state == "retry_wait" else None,
        "last_error": job.last_error,
        "can_retry": job.state == "attention" and job.attention > 0,
    }


def status_for_partner(db, partner_id, operation_id=None):
    partner = db.get(Partner, partner_id)
    if partner is None:
        raise AppError("همکار پیدا نشد", 404)
    # Common reads stay O(1) and never hydrate journal payloads.
    if operation_id is not None:
        job = db.get(PartnerBanJob, operation_id)
        op = None if job else _legacy_view(db, operation_id)
        owner_id = job.partner_id if job else op.partner_id if op else None
        if owner_id != partner_id:
            raise AppError("عملیات پیدا نشد", 404)
        return {"banned": bool(partner.banned), "job": job_view(job, op)}
    job = db.scalar(select(PartnerBanJob).where(PartnerBanJob.partner_id == partner_id)
                    .order_by(PartnerBanJob.operation_id.desc()).limit(1))
    legacy_id = pending_batch(db, partner_id)
    if legacy_id is not None and (job is None or job.operation_id != legacy_id):
        return {"banned": bool(partner.banned), "job": job_view(None, _legacy_view(db, legacy_id))}
    return {"banned": bool(partner.banned), "job": job_view(job, None) if job else None}


def _accepted(partner, job, op=None):
    view = job_view(job, op)
    return {
        "id": partner.id, "banned": bool(partner.banned),
        "job_id": view["id"], "job": view,
        "status_url": f"/admin/partners/{partner.id}/ban-job",
    }


def _lock_panel_identities(db, partner_id):
    from app.services.product_policy import row_lock

    panel_ids = select(Product.panel_id).join(Subscription).where(Subscription.partner_id == partner_id)
    # The locks serialize acceptance with rare origin/secure-route changes.
    # Hydrate only panel ids. The subscription boundary is independent.
    db.scalars(row_lock(db, select(Panel.id).where(Panel.id.in_(panel_ids)).order_by(Panel.id))).all()


def ensure_panel_destination_can_change(db, panel_id):
    owner_ids = select(Subscription.partner_id).join(Product).where(Product.panel_id == panel_id)
    if db.scalar(select(PanelOperation.id).where(
        PanelOperation.partner_id.in_(owner_ids),
        PanelOperation.kind == "partner_ban",
        PanelOperation.status.in_(ACTIVE),
    ).limit(1)) is not None:
        raise AppError("نشانی این پنل تا تعیین تکلیف مسدودی همکاران قابل تغییر نیست", 409)


def completed_ban(db, partner_id, *, before=None, historical_only=False):
    query = select(PanelOperation.id).where(
        PanelOperation.partner_id == partner_id, PanelOperation.kind == "partner_ban",
        PanelOperation.status == "completed",
    )
    if before is not None:
        query = query.where(PanelOperation.id < before)
    if historical_only:
        query = query.outerjoin(PartnerBanJob).where(
            (PartnerBanJob.operation_id.is_(None)) | PartnerBanJob.legacy.is_(True),
        )
    operation_id = db.scalar(query.order_by(PanelOperation.id.desc()).limit(1))
    if operation_id is not None and _legacy_direction(_legacy_view(db, operation_id)) is True:
        return operation_id
    return None


def set_account_ban(db, partner_id, banned):
    from app.services.subscriptions import lock_partner_row

    partner = lock_partner_row(db, partner_id, allow_banned=True)
    if partner.banned != banned:
        partner.banned, partner.updated_at = banned, utcnow()
        db.commit()
    return {"id": partner_id, "banned": banned}


def accept(db, *, partner_id, banned, actor):
    from app.services.subscriptions import lock_partner_row

    partner = lock_partner_row(db, partner_id, allow_banned=True)
    current_id = pending_batch(db, partner_id)
    if current_id is not None:
        current = db.get(PartnerBanJob, current_id)
        op = None if current else _legacy_view(db, current_id)
        direction = current.banned if current else _legacy_direction(op)
        if direction is not banned:
            raise BanConflict(job_view(current, op))
        return _accepted(partner, current, op)

    if db.scalar(select(PanelOperation.id).where(
        PanelOperation.partner_id == partner_id,
        PanelOperation.kind != "partner_ban",
        PanelOperation.status.in_(ACTIVE),
    ).limit(1)) is not None:
        raise AppError("ابتدا عملیات ناتمام همکار را تعیین تکلیف کنید", 409)

    source_ban_id = None if banned else completed_ban(db, partner_id, historical_only=True)
    _lock_panel_identities(db, partner_id)
    boundary = db.scalar(select(func.max(Subscription.id)).where(Subscription.partner_id == partner_id)) or 0
    op = PanelOperation(
        partner_id=partner_id, product_id=None, subscription_id=None, kind="partner_ban", status="pending",
        payload=json.dumps({"banned": banned, "actor_type": actor.type, "actor_id": actor.id}),
    )
    db.add(op)
    db.flush()
    job = PartnerBanJob(
        operation_id=op.id, partner_id=partner_id, banned=banned, actor_id=actor.id, boundary=boundary,
        source_ban_id=source_ban_id, legacy_account_coupled=False,
        state="discovering",
    )
    db.add(job)
    db.commit()
    return _accepted(partner, job)


def retry(db, partner_id, operation_id):
    from app.services.subscriptions import lock_partner_row

    partner = lock_partner_row(db, partner_id, allow_banned=True)
    op = db.get(PanelOperation, operation_id, with_for_update=True)
    job = db.get(PartnerBanJob, operation_id)
    if job is None or op is None or job.partner_id != partner_id:
        raise AppError("عملیات پیدا نشد", 404)
    if job.state == "attention" and job.attention:
        count = db.execute(update(PartnerBanTarget).where(
            PartnerBanTarget.operation_id == operation_id, PartnerBanTarget.state == "attention",
            PartnerBanTarget.review_ref.is_(None),
        ).values(state="pending", attempts=0, ready_at=0)).rowcount
        if count:
            _resume(job, op, count)
            db.commit()
    elif job.state == "attention":
        raise AppError(LEGACY_ERROR, 409)
    return _accepted(partner, job)


def _resume(job, op, count):
    job.attention -= count
    job.state, job.ready_at = "running", 0
    job.updated_at = utcnow()
    op.status, op.last_error = "pending", None


def resolve_target(db, partner_id, operation_id, subscription_id, *, actor_id, review_ref, action, note):
    from app.services.subscriptions import lock_partner_row

    note = note.strip()
    if not 5 <= len(note) <= 500 or action not in ("keep", "unban"):
        raise AppError("تصمیم معتبر و توضیح ۵ تا ۵۰۰ نویسه‌ای لازم است", 422)
    partner = lock_partner_row(db, partner_id, allow_banned=True)
    op = db.get(PanelOperation, operation_id, with_for_update=True)
    job = db.get(PartnerBanJob, operation_id)
    if job is None or op is None or job.partner_id != partner_id:
        raise AppError("عملیات پیدا نشد", 404)
    previous = db.get(PartnerBanDecision, (operation_id, subscription_id, review_ref))
    if previous is not None:
        if (previous.action, previous.note, previous.actor_id) == (action, note, actor_id):
            return _accepted(partner, job)
        raise AppError(REVIEW_CHANGED, 409)
    target = db.get(PartnerBanTarget, (operation_id, subscription_id), with_for_update=True)
    if target is None:
        raise AppError("اشتراک در عملیات پیدا نشد", 404)
    if (job.state != "attention" or target.state != "attention" or target.review_ref != review_ref
            or target.review_observed_at is None or not target.review_fingerprint):
        raise AppError(REVIEW_CHANGED, 409)
    if action == "unban" and (job.banned or not target.review_can_unban):
        raise AppError("شواهد فعلی مجوز رفع مسدودی این اشتراک را نمی‌دهد", 409)

    db.add(PartnerBanDecision(operation_id=operation_id, subscription_id=subscription_id, review_ref=review_ref,
                              actor_id=actor_id, action=action, note=note, observed_at=target.review_observed_at))
    target.state, target.attempts, target.ready_at = "pending", 0, 0
    _resume(job, op, 1)
    db.commit()
    return _accepted(partner, job)


def issue_sample(db, operation_id):
    rows = db.scalars(select(PartnerBanTarget).where(
        PartnerBanTarget.operation_id == operation_id, PartnerBanTarget.state.in_(("attention", "retry")),
    ).order_by(PartnerBanTarget.state, PartnerBanTarget.review_ref.is_(None),
               PartnerBanTarget.ready_at, PartnerBanTarget.subscription_id).limit(12)).all()
    return [{"subscription_id": row.subscription_id, "state": row.state, "reason": row.last_error,
             "review": {"ref": row.review_ref, "observed_at": _iso(row.review_observed_at),
                        "username": row.email.partition("@")[0], "panel_id": row.panel_id,
                        "remote_user_id": row.user_id, "can_unban": bool(row.review_can_unban)}
             if row.review_ref and row.state == "attention" else None} for row in rows]


def has_retryable_issue(db, operation_id):
    return db.scalar(select(PartnerBanTarget.subscription_id).where(
        PartnerBanTarget.operation_id == operation_id, PartnerBanTarget.state == "attention",
        PartnerBanTarget.review_ref.is_(None),
    ).limit(1)) is not None
