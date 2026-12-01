"""Reports and receipts based on committed journals, never current tariffs.

The report period is the registration time (created_at) of completed operation
records; it is not the settlement timestamp. The payload is a historical
snapshot and its public fields are explicitly allow-listed below.
"""
from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import hmac
import json

from sqlalchemy import String, Numeric, Integer, and_, case, cast, func, literal, literal_column, or_, select, true, union_all
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.core.config import settings
from app.core.db_types import MYSQL_TABLE_OPTIONS
from app.core.errors import AppError
from app.core.search import contains_text
from app.core.timeutil import (
    TZ, end_of_day_ts, format_datetime_jalali, format_jalali_date, format_jalali_ts,
    now_tehran, parse_jalali_to_date, today_tehran,
)
from app.models import Panel, PanelOperation, Partner, PartnerProductCredit, PartnerProductPolicy, Product, Subscription, WalletLedger
from app.models.notification_state import AccountNoticeEvent, NotificationRead
from app.services.present import present_ledger, present_subscription
from app.services.partner_directory import partner_search
from app.services.product_policy import EffectivePolicy

PURCHASES = ("create", "increase", "reset_traffic")
REFUNDS = ("decrease", "delete")
NOTIFY_STATUSES = ("attention", "completed", "failed", "closed")
METRIC_COUNTS = ("orders", "missing_details")
METRIC_AMOUNTS = ("toman", "credit_gb", "credit_days", "refund_gb", "refund_days")
METRIC_JSON_PATHS = {
    "charge_toman": "$.charge.toman",
    "reset_cost": "$.cost",
    "charge_credit_gb": "$.charge.gb_from_credit",
    "charge_credit_days": "$.charge.days_from_credit",
    "refund_gb": "$.gb_back",
    "refund_days": "$.days_back",
}


def period(start: str | None, end: str | None, *, default_days: int = 30):
    try:
        last = parse_jalali_to_date(end) if end else today_tehran()
        first = parse_jalali_to_date(start) if start else last - timedelta(days=default_days - 1)
        if first > last or (last - first).days > 365:
            raise ValueError
        left = datetime.combine(first, time.min, TZ).astimezone(timezone.utc)
        right = datetime.combine(last + timedelta(days=1), time.min, TZ).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise AppError("بازهٔ تاریخ نامعتبر است؛ حداکثر ۳۶۶ روز انتخاب کنید.")
    return left, right, {"start": format_jalali_date(first), "end": format_jalali_date(last)}


def _safe_json_payload():
    return case((func.json_valid(PanelOperation.payload) == 1, PanelOperation.payload), else_=literal("{}"))


def _json_number(db: Session, key: str, projected=None):
    raw = projected.c[key] if projected is not None else func.json_extract(_safe_json_payload(), METRIC_JSON_PATHS[key])
    if db.get_bind().dialect.name == "mysql":
        # JSON_UNQUOTE returns utf8mb4_bin, unlike the report's bound literals.
        raw = func.json_unquote(raw).collate(MYSQL_TABLE_OPTIONS["mysql_collate"])
    return cast(func.nullif(raw, "null"), Numeric(24, 6))


def _report_projection(db, query):
    if db.get_bind().dialect.name != "mysql":
        return query, None
    # Read each document once. Keep the projected values as JSON so the
    # existing UNQUOTE/NULLIF/CAST behavior also applies to legacy payloads.
    columns = ", ".join(f"{name} JSON PATH '{path}'" for name, path in METRIC_JSON_PATHS.items())
    projected = func.json_table(_safe_json_payload(), literal_column(f"'$' COLUMNS ({columns})")) \
        .table_valued(*METRIC_JSON_PATHS, name="report_json")
    return query.join_from(PanelOperation, projected, true()), projected


def _op_filters(owner: int | None, product_id: int | None = None):
    clauses = []
    if owner is not None:
        clauses.append(PanelOperation.partner_id == owner)
    if product_id is not None:
        clauses.append(PanelOperation.product_id == product_id)
    return clauses


def _ledger_filters(owner: int | None, product_id: int | None = None):
    clauses = []
    if owner is not None:
        clauses.append(WalletLedger.partner_id == owner)
    if product_id is not None:
        clauses.append(WalletLedger.product_id == product_id)
    return clauses


def _number(value):
    if value is None:
        return None
    try:
        d = Decimal(str(value))
        if not d.is_finite():
            return None
        return format(d, "f")
    except (InvalidOperation, ValueError, TypeError):
        return None


def _metrics_columns(db, projected):
    buy = PanelOperation.kind.in_(PURCHASES)
    refund = PanelOperation.kind.in_(REFUNDS)
    charge_toman = _json_number(db, "charge_toman", projected)
    reset = PanelOperation.kind == "reset_traffic"
    toman = case((reset, func.coalesce(charge_toman, _json_number(db, "reset_cost", projected))), else_=charge_toman)
    gb = case((reset, literal(0)), else_=_json_number(db, "charge_credit_gb", projected))
    days = case((reset, literal(0)), else_=_json_number(db, "charge_credit_days", projected))
    gb_back = _json_number(db, "refund_gb", projected)
    days_back = _json_number(db, "refund_days", projected)
    missing = or_(and_(buy, or_(toman.is_(None), gb.is_(None), days.is_(None))), and_(refund, or_(gb_back.is_(None), days_back.is_(None))))
    total = lambda c, value: func.coalesce(func.sum(case((c, value), else_=0)), 0)
    return [
        total(buy, 1).label("orders"),
        total(buy, toman).label("toman"),
        total(buy, gb).label("credit_gb"),
        total(buy, days).label("credit_days"),
        total(refund, gb_back).label("refund_gb"),
        total(refund, days_back).label("refund_days"),
        total(missing, 1).label("missing_details"),
    ]


def _metrics(row, *, prefix=""):
    return {"orders": int(row[prefix + "orders"]),
            **{name: _number(row[prefix + name]) for name in METRIC_AMOUNTS},
            "missing_details": int(row[prefix + "missing_details"])}


def _payload(op: PanelOperation) -> dict:
    try:
        payload = json.loads(op.payload)
        return payload if isinstance(payload, dict) else {}
    except (ValueError, TypeError):
        return {}


def operation_receipt(op: PanelOperation) -> dict:
    """No raw payload, notes, URLs, credentials or guessed historical rates."""
    data = _payload(op)
    charge = data.get("charge") if isinstance(data.get("charge"), dict) else {}
    snapshot = data.get("policy_snapshot") if isinstance(data.get("policy_snapshot"), dict) else {}
    toman = charge.get("toman", data.get("cost"))
    return {
        "source": "operation", "id": op.id, "kind": op.kind, "status": op.status,
        "partner_id": op.partner_id, "product_id": op.product_id,
        "product_name": data.get("product_name") if isinstance(data.get("product_name"), str) else None,
        "subscription_id": op.subscription_id, "username": op.username,
        "created_jalali": format_datetime_jalali(op.created_at),
        "actor_type": data.get("actor_type") if data.get("actor_type") in ("admin", "partner", "system") else None,
        "actor_id": data.get("actor_id") if isinstance(data.get("actor_id"), int) else None,
        "charge": {"toman": _number(toman), "credit_gb": _number(charge.get("gb_from_credit", 0 if op.kind == "reset_traffic" else None)), "credit_days": _number(charge.get("days_from_credit", 0 if op.kind == "reset_traffic" else None)),
                   "need_gb": _number(charge.get("need_gb", data.get("used_gb"))), "need_days": _number(charge.get("need_days"))},
        "refund": {"gb": _number(data.get("gb_back")), "days": _number(data.get("days_back")),
                   "state": ("credited" if op.status == "completed" else "not_final") if op.kind in REFUNDS else None},
        "old_cap": _number(data.get("old_cap")), "new_cap": _number(data.get("new_cap", data.get("cap_gb"))),
        "old_end": _safe_date(data.get("old_expired_at")), "new_end": _safe_date(data.get("new_expired_at", data.get("expired_at"))),
        "price_per_gb": _number(data.get("price_per_gb", snapshot.get("price_per_gb"))),
        "price_per_day": _number(data.get("price_per_day", snapshot.get("price_per_day"))),
    }


def _safe_date(timestamp):
    try:
        return format_jalali_ts(int(timestamp)) if timestamp is not None else None
    except (ValueError, TypeError, OSError, OverflowError):
        return None


def _report_products_and_totals(db, filters, search, limit, offset):
    names = (*METRIC_COUNTS, *METRIC_AMOUNTS)
    # Fold the journal once. The product search and pagination apply only to
    # group rows. The total and the product page read the same statement snapshot.
    query, projected = _report_projection(db, select(PanelOperation.product_id.label("id"), func.count().label("operation_total")))
    rollup = query.add_columns(*_metrics_columns(db, projected)).where(*filters).group_by(PanelOperation.product_id).cte("report_product_rollup")
    products = select(rollup.c.id, Product.name, *(rollup.c[name] for name in names)).join(Product, Product.id == rollup.c.id)
    if search:
        products = products.where(contains_text(Product.name, search))
    page = products.order_by(rollup.c.id).limit(limit).offset(offset).subquery()
    product_count = select(func.count()).select_from(products.subquery()).scalar_subquery().label("product_total")
    totals = select(*(func.coalesce(func.sum(rollup.c[name]), 0).label(f"scope_{name}") for name in names),
                    func.coalesce(func.sum(rollup.c.operation_total), 0).label("total"), product_count).subquery()
    rows = db.execute(select(totals, page).select_from(totals.outerjoin(page, true())).order_by(page.c.id)).mappings().all()
    first = rows[0]
    items = [{"id": row["id"], "name": row["name"], **_metrics(row)} for row in rows if row["id"] is not None]
    return _metrics(first, prefix="scope_"), int(first["total"]), items, int(first["product_total"])


def _report_partner_groups(db, filters, search, limit, offset):
    has_entries = select(literal(1)).where(PanelOperation.partner_id == Partner.id, *filters).exists()
    domain = select(Partner.id, Partner.username.label("name")).where(has_entries)
    if search:
        domain = domain.where(partner_search(search))
    total = db.scalar(domain.with_only_columns(func.count(), maintain_column_froms=True))
    page = domain.order_by(Partner.id).limit(limit).offset(offset).subquery()
    # The page contains only IDs and display names. Evaluate historical JSON
    # only for members of that page, through the partner/date index.
    query, projected = _report_projection(db, select(page).join(PanelOperation, PanelOperation.partner_id == page.c.id))
    query = (query.add_columns(*_metrics_columns(db, projected)).where(*filters)
             .group_by(page.c.id, page.c.name).order_by(page.c.id))
    rows = db.execute(query).mappings()
    return [{"id": row["id"], "name": row["name"], **_metrics(row)} for row in rows], int(total or 0)


def report(db: Session, owner: int | None, product_id: int | None, start: str | None, end: str | None, limit: int, offset: int, *,
           admin: bool, partner_limit: int = 20, partner_offset: int = 0, partner_q: str = "",
           product_limit: int = 20, product_offset: int = 0, product_q: str = ""):
    left, right, dates = period(start, end)
    base = [*_op_filters(owner, product_id), PanelOperation.created_at >= left, PanelOperation.created_at < right]
    definite = [*base, PanelOperation.status == "completed", PanelOperation.kind.in_((*PURCHASES, *REFUNDS))]
    metrics, total, products, product_total = _report_products_and_totals(db, definite, product_q.strip(), product_limit, product_offset)
    partners, partner_total = [], 0
    if admin:
        partners, partner_total = _report_partner_groups(db, definite, partner_q.strip(), partner_limit, partner_offset)
    adjustment_filter = [*_ledger_filters(owner, product_id), WalletLedger.reason == "admin_adjust", WalletLedger.created_at >= left, WalletLedger.created_at < right]
    adjustments = db.execute(select(WalletLedger.asset, func.sum(case((WalletLedger.amount > 0, WalletLedger.amount), else_=0)).label("added"),
        func.sum(case((WalletLedger.amount < 0, -WalletLedger.amount), else_=0)).label("removed"))
        .where(*adjustment_filter).group_by(WalletLedger.asset)).all()
    rows = db.scalars(select(PanelOperation).where(*definite).order_by(PanelOperation.created_at.desc(), PanelOperation.id.desc()).limit(limit).offset(offset)).all()
    excluded = db.scalar(select(func.count()).select_from(PanelOperation).where(*base, PanelOperation.kind.in_((*PURCHASES, *REFUNDS)), PanelOperation.status != "completed")) or 0
    return {"period": dates, "metrics": metrics, "products": products, "product_total": product_total,
            "partners": partners, "partner_total": partner_total,
            "adjustments": [{"asset": r.asset, "added": _number(r.added), "removed": _number(r.removed)} for r in adjustments],
            "items": [operation_receipt(r) for r in rows], "total": int(total), "excluded_operations": int(excluded)}


def _ledger_item(row):
    item = present_ledger(row)
    item["subscription_username"] = row.subscription.username if row.subscription is not None and row.subscription.partner_id == row.partner_id else None
    if item["subscription_username"] is None:
        item["subscription_id"] = None
    return item


def ledger(db: Session, owner: int | None, product_id: int | None, asset: str | None, reason: str | None,
           start: str | None, end: str | None, limit: int, offset: int):
    filters = _ledger_filters(owner, product_id)
    if asset:
        if asset not in ("toman", "gb", "days"):
            raise AppError("نوع دارایی نامعتبر است.")
        filters.append(WalletLedger.asset == asset)
    if reason:
        filters.append(WalletLedger.reason == reason)
    if start or end:
        left, right, _ = period(start, end, default_days=366)
        filters.extend([WalletLedger.created_at >= left, WalletLedger.created_at < right])
    rows = db.scalars(select(WalletLedger).options(joinedload(WalletLedger.product), joinedload(WalletLedger.partner), joinedload(WalletLedger.subscription))
        .where(*filters).order_by(WalletLedger.created_at.desc(), WalletLedger.id.desc()).limit(limit).offset(offset)).all()
    count = db.scalar(select(func.count()).select_from(WalletLedger).where(*filters)) or 0
    return {"items": [_ledger_item(r) for r in rows], "total": int(count)}


def get_operation_receipt(db: Session, op_id: int, owner: int | None):
    op = db.scalar(select(PanelOperation).where(PanelOperation.id == op_id, *_op_filters(owner)))
    if op is None:
        raise AppError("رسید یافت نشد.", 404)
    return operation_receipt(op)


def get_ledger_receipt(db: Session, ledger_id: int, owner: int | None):
    row = db.scalar(select(WalletLedger).where(WalletLedger.id == ledger_id, *_ledger_filters(owner)).options(joinedload(WalletLedger.product), joinedload(WalletLedger.partner), joinedload(WalletLedger.subscription)))
    if row is None:
        raise AppError("رسید یافت نشد.", 404)
    # Only use explicitly associated ledger IDs. Never join by coincident dates,
    # usernames or amounts; old rows lacking an ID association get a single-row receipt.
    associated = []
    if row.product_id is not None:
        if db.get_bind().dialect.name == "mysql":
            conditions = [func.json_contains(PanelOperation.payload, str(row.id), f"$.{key}") == 1 for key in ("charge_ledger_ids", "refund_ledger_ids")]
        else:
            conditions = []
            for key in ("charge_ledger_ids", "refund_ledger_ids"):
                values = func.json_each(PanelOperation.payload, f"$.{key}").table_valued("value")
                conditions.append(select(literal(1)).select_from(values).where(values.c.value == row.id).correlate(PanelOperation).exists())
        associated = db.scalars(select(PanelOperation).where(*_op_filters(row.partner_id, row.product_id), or_(*conditions)).limit(2)).all()
    if len(associated) == 1:
        result = operation_receipt(associated[0])
        result["ledger_entry"] = _ledger_item(row)
        return result
    return {"source": "ledger", "id": row.id, "kind": row.reason, "status": "recorded", "created_jalali": format_datetime_jalali(row.created_at),
            "ledger_entry": _ledger_item(row), "historical_details_unavailable": row.reason != "admin_adjust"}


def timeline(db: Session, owner: int | None, subscription_id: int | None, limit: int):
    filters = _op_filters(owner)
    if subscription_id is not None:
        # Deletion clears the FK, but preserves the historical ID in the journal.
        # SQLite may reuse that number for a different subscription.
        filters.append(PanelOperation.subscription_id == subscription_id)
    operations = db.scalars(select(PanelOperation).where(*filters).order_by(PanelOperation.created_at.desc(), PanelOperation.id.desc()).limit(limit)).all()
    rows = [] if subscription_id is not None else db.scalars(select(WalletLedger).where(*_ledger_filters(owner), WalletLedger.reason == "admin_adjust").order_by(WalletLedger.created_at.desc(), WalletLedger.id.desc()).limit(limit)).all()
    entries = [(op.created_at, operation_receipt(op)) for op in operations]
    entries += [(row.created_at, {"source": "ledger", "id": row.id, "kind": row.reason, "status": "recorded", "created_jalali": format_datetime_jalali(row.created_at), "ledger_entry": _ledger_item(row)}) for row in rows]
    entries.sort(key=lambda item: item[0], reverse=True)
    return {"items": [item for _, item in entries[:limit]]}


def wallet_identity(viewer_role: str, viewer_id: int, target_partner_id: int, balance: int):
    """Opaque, role/viewer/owner-bound display identity. No raw amount persists in browser."""
    scope = f"{viewer_role}:{viewer_id}:partner:{target_partner_id}"
    digest = lambda text: hmac.new(settings.secret_key.encode(), text.encode(), hashlib.sha256).hexdigest()
    return {"account_key": digest(f"wallet-account:{scope}"),
            "wallet_fingerprint": digest(f"wallet-balance:{scope}:{int(balance)}")}


def home_summary(db: Session, owner: int | None):
    now = int(now_tehran().timestamp())
    horizon = end_of_day_ts(today_tehran() + timedelta(days=7))
    where = [] if owner is None else [Subscription.partner_id == owner]
    state = case((and_(Subscription.banned.is_(True), Subscription.blocked_by_partner_ban.is_(True)), "banned_partner"),
                 (Subscription.banned.is_(True), "banned"), (Subscription.expired_at <= now, "expired"), else_="active")
    states = {"active": 0, "expired": 0, "banned": 0, "banned_partner": 0}
    for name, count in db.execute(select(state, func.count()).where(*where).group_by(state)):
        states[name] = int(count)
    near_filters = [*where, Subscription.expired_at > now, Subscription.expired_at <= horizon]
    near_count = db.scalar(select(func.count()).select_from(Subscription).where(*near_filters)) or 0
    near_rows = db.scalars(select(Subscription).where(*near_filters).options(joinedload(Subscription.partner), joinedload(Subscription.product).joinedload(Product.panel))
        .order_by(Subscription.expired_at).limit(3)).all()
    result = {"subscription_count": sum(states.values()), "states": states, "near_expiry_count": int(near_count),
              "near_expiry": [present_subscription(row) for row in near_rows], "recent": ledger(db, owner, None, None, None, None, None, 3, 0)["items"]}
    if owner is None:
        result.update({"panels": db.scalar(select(func.count()).select_from(Panel)) or 0,
                       "products": db.scalar(select(func.count()).select_from(Product)) or 0,
                       "partners": db.scalar(select(func.count()).select_from(Partner)) or 0})
    else:
        partner = db.get(Partner, owner)
        identity = wallet_identity("partner", owner, partner.id, partner.balance_toman)
        credits = db.execute(select(PartnerProductCredit, Product.name).join(Product, Product.id == PartnerProductCredit.product_id).where(PartnerProductCredit.partner_id == owner).order_by(Product.name)).all()
        policy_rows = db.execute(select(Product, PartnerProductPolicy).outerjoin(PartnerProductPolicy, and_(PartnerProductPolicy.product_id == Product.id, PartnerProductPolicy.partner_id == owner)).options(joinedload(Product.panel))).all()
        buyable_product_count = sum(1 for product, relation in policy_rows if EffectivePolicy(product, partner, relation).can_create)
        result.update({"buyable_product_count": buyable_product_count, "username": partner.username, "display_name": getattr(partner, "display_name", None), "sales_suspended": bool(getattr(partner, "sales_suspended", False)),
                       "balance_toman": int(partner.balance_toman), **identity,
                       "credits": [{"id": row.product_id, "name": name, "credit_gb": _number(row.credit_gb), "credit_days": row.credit_days} for row, name in credits]})
    return result


def _notification_events(owner: int | None, role: str, user_id: int):
    """Virtual event stream with stable source IDs: one per important status.

    Financial operations are included upon completed status; failures or
    unresolved issues are included when significant for the owning account.
    Use the persisted order registration time for operations, and journal time
    for adjustments; no invented settlement timestamp or historical event copy.
    No live panel requests or background polling are involved.
    """
    operation = select((literal("op:") + cast(PanelOperation.id, String) + literal(":") + PanelOperation.status).label("event_key"),
        literal("operation").label("source"), PanelOperation.id.label("source_id"), PanelOperation.kind.label("kind"),
        PanelOperation.status.label("status"), PanelOperation.created_at.label("created_at"))
    operation = operation.where(*_op_filters(owner), PanelOperation.status.in_(NOTIFY_STATUSES), or_(PanelOperation.status != "completed", PanelOperation.kind.in_((*PURCHASES, *REFUNDS, "partner_ban", "ban", "unban"))))
    adjusted = select((literal("ledger:") + cast(WalletLedger.id, String)).label("event_key"), literal("ledger").label("source"), WalletLedger.id.label("source_id"),
        WalletLedger.reason.label("kind"), literal("recorded").label("status"), WalletLedger.created_at.label("created_at"))
    adjusted = adjusted.where(*_ledger_filters(owner), WalletLedger.reason == "admin_adjust")
    account = select((literal("account:") + cast(AccountNoticeEvent.id, String)).label("event_key"), literal("account").label("source"), AccountNoticeEvent.id.label("source_id"),
        AccountNoticeEvent.kind.label("kind"), literal("recorded").label("status"), AccountNoticeEvent.created_at.label("created_at"))
    account = account.where(AccountNoticeEvent.role == role, AccountNoticeEvent.owner_id == user_id)
    return union_all(operation, adjusted, account).subquery()


def notifications(db: Session, role: str, user_id: int, limit: int = 50, offset: int = 0):
    events = _notification_events(user_id if role == "partner" else None, role, user_id)
    join = and_(NotificationRead.role == role, NotificationRead.owner_id == user_id, NotificationRead.event_key == events.c.event_key)
    base = events.outerjoin(NotificationRead, join)
    unread = db.scalar(select(func.count()).select_from(base).where(NotificationRead.event_key.is_(None))) or 0
    total = db.scalar(select(func.count()).select_from(events)) or 0
    rows = db.execute(select(events, NotificationRead.read_at).select_from(base).order_by(events.c.created_at.desc(), events.c.event_key.desc()).limit(limit).offset(offset)).all()
    return {"total": int(total), "unread": int(unread), "items": [{"id": row.event_key, "source": row.source, "source_id": row.source_id,
        "kind": row.kind, "status": row.status, "read": row.read_at is not None, "created_jalali": format_datetime_jalali(row.created_at)} for row in rows]}


def mark_notification(db: Session, role: str, user_id: int, event_key: str):
    events = _notification_events(user_id if role == "partner" else None, role, user_id)
    if db.scalar(select(events.c.event_key).where(events.c.event_key == event_key)) is None:
        raise AppError("اعلان یافت نشد.", 404)
    if db.get(NotificationRead, (role, user_id, event_key)) is None:
        try:
            with db.begin_nested():
                db.add(NotificationRead(role=role, owner_id=user_id, event_key=event_key))
                db.flush()
        except IntegrityError:
            # Another request from the same account marked the same event read.
            pass
    return {"ok": True}
