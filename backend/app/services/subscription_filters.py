"""Server-side subscription list predicates shared by both roles.

Consumption is intentionally not polled for list filtering; only persisted status
and Tehran calendar dates are used. The caller always supplies its own scope.
"""
from datetime import timedelta

from sqlalchemy import and_, or_, select

from app.core.errors import AppError
from app.core.search import contains_text
from app.core.timeutil import end_of_day_ts, now_tehran, parse_jalali_to_date
from app.models import Product, Subscription


def predicates(*, partner_id=None, product_id=None, panel_id=None, q=None,
               status=None, expiry_from=None, expiry_to=None):
    conditions = []
    if partner_id is not None:
        conditions.append(Subscription.partner_id == partner_id)
    if product_id is not None:
        conditions.append(Subscription.product_id == product_id)
    if panel_id is not None:
        conditions.append(Subscription.product_id.in_(select(Product.id).where(Product.panel_id == panel_id)))
    if q and q.strip():
        term = q.strip().lower()
        match = contains_text(Subscription.username, term)
        if term.isascii() and term.isdecimal() and len(term) <= 10:
            match = or_(match, Subscription.id == int(term), Subscription.v2_user_id == int(term))
        conditions.append(match)
    current = now_tehran()
    now_ts = int(current.timestamp())
    if status == 'active':
        conditions.append(and_(Subscription.banned.is_(False), Subscription.expired_at > now_ts))
    elif status == 'expired':
        conditions.append(and_(Subscription.banned.is_(False), Subscription.expired_at <= now_ts))
    elif status == 'banned':
        conditions.append(and_(Subscription.banned.is_(True), Subscription.blocked_by_partner_ban.is_(False)))
    elif status == 'banned_partner':
        conditions.append(and_(Subscription.banned.is_(True), Subscription.blocked_by_partner_ban.is_(True)))
    elif status == 'near_expiry':
        conditions.append(and_(Subscription.expired_at > now_ts, Subscription.expired_at <= end_of_day_ts(current.date() + timedelta(days=7))))
    elif status:
        raise AppError('وضعیت فیلتر نامعتبر است', 422)
    try:
        first = parse_jalali_to_date(expiry_from) if expiry_from else None
        last = parse_jalali_to_date(expiry_to) if expiry_to else None
        if first and last and first > last:
            raise ValueError
        if first:
            conditions.append(Subscription.expired_at > end_of_day_ts(first - timedelta(days=1)))
        if last:
            conditions.append(Subscription.expired_at <= end_of_day_ts(last))
    except (ValueError, OverflowError) as exc:
        raise AppError('بازهٔ تاریخ انقضا نامعتبر است', 422) from exc
    return conditions
