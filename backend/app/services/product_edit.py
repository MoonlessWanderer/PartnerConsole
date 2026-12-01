"""Scoped, versioned product edits and evidence-based legacy identity repair."""
from __future__ import annotations

import json

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import AppError, EditConflict
from app.core.timeutil import utcnow
from app.models import PanelOperation, Partner, Product, Subscription
from app.services.panels import normalize_domain, plan_warnings
from app.services.product_policy import LIMIT_FIELDS, POLICY_FIELDS, lock_product, row_lock, validate_limits


def conflict():
    return EditConflict()


def nonblank(value: str, label: str) -> str:
    trimmed = value.strip()
    if not trimmed:
        raise AppError(f"{label} نمی‌تواند خالی باشد")
    return trimmed


def _missing_identities(product_id: int):
    return select(Subscription).where(
        Subscription.product_id == product_id,
        or_(Subscription.email_domain.is_(None), Subscription.email_domain == "", Subscription.plan_id.is_(None)),
    ).order_by(Subscription.id)


def _identity_locks(db: Session, product_id: int) -> set[int]:
    """Lock owners, then affected subscriptions, then product (caller).

    Only a domain edit with incomplete legacy identities uses this path. It
    avoids acquiring a subscription lock after a product lock, which would
    invert the order used by subscription financial commits.
    """
    rows = db.execute(_missing_identities(product_id).with_only_columns(Subscription.id, Subscription.partner_id)).all()
    from app.services.partner_ban import ensure_no_partner_ban

    for partner_id in sorted({row.partner_id for row in rows}):
        db.scalar(row_lock(db, select(Partner.id).where(Partner.id == partner_id)))
        ensure_no_partner_ban(db, partner_id)
    ids = {row.id for row in rows}
    for sub_id in sorted(ids):
        db.scalar(row_lock(db, select(Subscription).where(Subscription.id == sub_id)))
    return ids


def _check_pending_identity(db: Session, product: Product):
    # Operations already prepared by the base version record identity. If an
    # imported legacy operation lacks it, a domain edit cannot infer the target.
    operations = db.scalars(select(PanelOperation).where(
        PanelOperation.product_id == product.id, PanelOperation.status.in_(("pending", "attention")),
    )).all()
    for operation in operations:
        try:
            snapshot = json.loads(operation.payload)
            targets = snapshot.get("targets", []) if operation.kind == "partner_ban" else [snapshot]
            if not targets or any(not target.get("email_domain") or not target.get("plan_id") for target in targets):
                raise ValueError()
        except (TypeError, ValueError, AttributeError):
            raise AppError(f"هویت تاریخی عملیات {operation.id} هنوز مشخص نیست؛ پیش از تغییر دامنه، عملیات را تعیین تکلیف کنید.", 409) from None


def _prove_and_repair(db: Session, product: Product, locked_ids: set[int], gateway_factory) -> int:
    candidates = list(db.scalars(_missing_identities(product.id).execution_options(populate_existing=True)))
    if not candidates:
        return 0
    if any(sub.id not in locked_ids for sub in candidates):
        raise conflict()
    if product.panel.status == "disabled":
        raise AppError("هویت اشتراک‌های قدیمی ناقص است؛ برای تثبیت هویت، پنل باید قابل خواندن باشد.", 409)
    verified = []
    try:
        with gateway_factory(product.panel) as gateway:
            for sub in candidates:
                expected_domain = sub.email_domain or product.email_domain
                expected_plan = sub.plan_id if sub.plan_id is not None else product.plan_id
                fetched = gateway.fetch_by_id(sub.v2_user_id)
                # fetch_by_id checks the returned remote id. The old, already
                # known username+domain must still match, rather than adopting
                # arbitrary remote data from a recycled id.
                email = str(fetched.get("email") or "").strip().lower()
                if email != f"{sub.username}@{expected_domain}".lower():
                    raise AppError(f"هویت دامنهٔ اشتراک {sub.id} قابل اثبات نیست؛ تغییر دامنه متوقف شد.", 409)
                remote_plan = fetched.get("plan_id")
                if remote_plan is None:
                    remote_plan = gateway.get_user_info(sub.v2_user_id).get("plan_id")
                if (isinstance(remote_plan, bool) or not str(remote_plan).isascii()
                        or not str(remote_plan).isdigit() or int(remote_plan) != int(expected_plan)):
                    raise AppError(f"هویت پلن اشتراک {sub.id} قابل اثبات نیست؛ تغییر دامنه متوقف شد.", 409)
                verified.append((sub, expected_domain, expected_plan))
    except AppError as exc:
        if exc.status_code == 409:
            raise
        raise AppError("خواندن هویت اشتراک قدیمی از پنل ممکن نبود؛ ابتدا دادهٔ قدیمی را بررسی کنید.", 409) from exc
    except Exception as exc:
        raise AppError("خواندن هویت اشتراک قدیمی از پنل ممکن نبود؛ ابتدا دادهٔ قدیمی را بررسی کنید.", 409) from exc
    # Do not begin repair before ALL ambiguous identities have been verified.
    for sub, domain, plan in verified:
        if not sub.email_domain:
            sub.email_domain = domain
        if sub.plan_id is None:
            sub.plan_id = plan
    return len(verified)


def update_product_fields(db: Session, product_id: int, version: int, updates: dict, gateway_factory):
    if "name" in updates:
        updates["name"] = nonblank(updates["name"], "نام محصول")
    if "email_domain" in updates:
        updates["email_domain"] = normalize_domain(updates["email_domain"])
        # If the value might change, acquire any legacy repair locks before
        # locking the product. An intervening edit is rejected by version.
        locked_ids = _identity_locks(db, product_id)
    else:
        locked_ids = set()
    product = lock_product(db, product_id)
    if product.version != version:
        raise conflict()
    validate_limits(**{field: updates.get(field, getattr(product, field)) for field in LIMIT_FIELDS})
    changed = {field: value for field, value in updates.items() if getattr(product, field) != value}
    warnings = []
    if "email_domain" in changed:
        _check_pending_identity(db, product)
        repaired = _prove_and_repair(db, product, locked_ids, gateway_factory)
        existing = db.scalar(select(func.count()).select_from(Subscription).where(Subscription.product_id == product.id))
        if existing:
            warnings.append("دامنه اشتراک‌های قبلی ثابت می‌ماند. دامنه جدید فقط برای ساخت اشتراک بعدی است.")
        if repaired:
            warnings.append(f"هویت تاریخی {repaired} اشتراک ناقص با مدرک معتبر پنل تثبیت شد.")
        if product.panel.status != "disabled":
            try:
                with gateway_factory(product.panel) as gateway:
                    plan = gateway.get_plan(product.plan_id)
                warnings.extend(plan_warnings(plan, changed["email_domain"]))
            except AppError as exc:
                warnings.append(exc.message)
            except Exception:
                warnings.append("خواندن پلن پنل ناموفق بود؛ تغییر دامنه مستقل ذخیره شد.")
        else:
            warnings.append("پنل غیرفعال است؛ اطلاعات پلن بررسی نشد.")
    if changed:
        for field, value in changed.items():
            setattr(product, field, value)
        product.version += 1
        if POLICY_FIELDS.intersection(changed):
            product.policy_version += 1
        product.updated_at = utcnow()
        db.flush()
    return product, warnings
