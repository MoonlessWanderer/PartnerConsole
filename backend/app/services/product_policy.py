"""The common product-policy resolver for catalog, quote and commit.

Writers of a partner/product relationship and financial operations acquire the
partner row before the product row. A product-only edit never takes a partner
lock after the product lock. SQLite uses BEGIN IMMEDIATE; MySQL/PostgreSQL use
row locks. The credit row remains independent of policy.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Partner, PartnerProductPolicy, Product
from app.services.billing import dec_str, gb_to_bytes

PERMISSIONS = (
    "allow_create", "allow_increase_gb", "allow_increase_days", "allow_decrease_gb",
    "allow_decrease_days", "allow_delete", "allow_reset_traffic", "allow_reset_link",
    "allow_ban", "allow_unban",
)
LIMIT_FIELDS = ("min_order_gb", "max_order_gb", "min_order_days", "max_order_days")
POLICY_FIELDS = frozenset((*PERMISSIONS, *LIMIT_FIELDS, "price_per_gb", "price_per_day",
                           "purchase_access", "active", "archived", "email_domain"))
MAX_ORDER_GB = Decimal(1000000)
MAX_ORDER_DAYS = 3650


def row_lock(db: Session, query):
    query = query.execution_options(populate_existing=True)
    if db.get_bind().dialect.name in {"mysql", "postgresql"}:
        query = query.with_for_update()
    return query


def lock_product(db: Session, product_id: int) -> Product:
    product = db.scalar(row_lock(db, select(Product).where(Product.id == product_id)))
    if product is None:
        raise AppError("محصول پیدا نشد", 404)
    return product


def permission_value(product: Product, permission: str) -> bool:
    # Defaults apply on insert; unflushed new model instances in service callers
    # and tests should resolve exactly like persisted default rows.
    return getattr(product, permission, None) is not False


@dataclass(frozen=True)
class EffectivePolicy:
    product: Product
    partner: Partner
    relation: PartnerProductPolicy | None

    @property
    def price_per_gb(self) -> int:
        override = self.relation.price_per_gb if self.relation is not None else None
        return int(self.product.price_per_gb if override is None else override)

    @property
    def price_per_day(self) -> int:
        override = self.relation.price_per_day if self.relation is not None else None
        return int(self.product.price_per_day if override is None else override)

    @property
    def purchase_allowed(self) -> bool:
        override = self.relation.purchase_allowed if self.relation is not None else None
        if override is not None:
            return bool(override)
        return (self.product.purchase_access or "all") == "all"

    @property
    def sales_suspended(self) -> bool:
        return bool(self.partner.sales_suspended)

    @property
    def can_create(self) -> bool:
        return (
            self.product.active is not False
            and not self.product.archived
            and permission_value(self.product, "allow_create")
            and self.purchase_allowed
            and not self.sales_suspended
            and not self.partner.banned
            and (self.product.panel is None or self.product.panel.status != "disabled")
        )

    def snapshot(self) -> dict:
        """JSON-serializable policy terms; display-only names/notes are excluded."""
        product = self.product
        return {
            "policy_version": int(product.policy_version or 1),
            "product_id": product.id,
            "partner_id": self.partner.id,
            "panel_id": product.panel_id,
            "plan_id": product.plan_id,
            "email_domain": product.email_domain,
            "price_per_gb": self.price_per_gb,
            "price_per_day": self.price_per_day,
            "purchase_allowed": self.purchase_allowed,
            "can_create": self.can_create,
            "sales_suspended": self.sales_suspended,
            "banned": bool(self.partner.banned),
            "active": product.active is not False,
            "archived": bool(product.archived),
            "min_order_gb": None if product.min_order_gb is None else dec_str(product.min_order_gb),
            "max_order_gb": None if product.max_order_gb is None else dec_str(product.max_order_gb),
            "min_order_days": product.min_order_days,
            "max_order_days": product.max_order_days,
            **{key: permission_value(product, key) for key in PERMISSIONS},
        }


def resolve_policy(db: Session, product: Product, partner: Partner, *, lock: bool = False) -> EffectivePolicy:
    """When locking, caller already owns the partner lock (and, if needed, sub lock)."""
    if lock:
        product = lock_product(db, product.id)
    query = select(PartnerProductPolicy).where(
        PartnerProductPolicy.partner_id == partner.id,
        PartnerProductPolicy.product_id == product.id,
    )
    relation = db.scalar(row_lock(db, query) if lock else query)
    return EffectivePolicy(product, partner, relation)


def relation_view(policy: EffectivePolicy) -> dict:
    relation = policy.relation
    return {
        "partner_id": policy.partner.id,
        "username": policy.partner.username,
        "display_name": policy.partner.display_name,
        "product_id": policy.product.id,
        "purchase_allowed": relation.purchase_allowed if relation else None,
        "price_per_gb": relation.price_per_gb if relation else None,
        "price_per_day": relation.price_per_day if relation else None,
        # The editor compares decimal strings so adjacent 64-bit integers
        # remain distinguishable after JSON is parsed by JavaScript.
        "price_per_gb_exact": str(relation.price_per_gb) if relation and relation.price_per_gb is not None else None,
        "price_per_day_exact": str(relation.price_per_day) if relation and relation.price_per_day is not None else None,
        "effective_price_per_gb": policy.price_per_gb,
        "effective_price_per_day": policy.price_per_day,
        "effective_purchase_allowed": policy.purchase_allowed,
        "can_create": policy.can_create,
        "version": int(relation.version) if relation else 0,
    }


def ensure_operation(policy: EffectivePolicy, action: str, *, gb_changed: bool = False,
                     days_changed: bool = False, actor_type: str = "partner") -> None:
    if actor_type == "partner" and policy.partner.banned:
        raise AppError("حساب همکار مسدود است", 403)
    if action == "create":
        if policy.product.active is False:
            raise AppError("این محصول خاموش است و ساخت اشتراک جدید ممکن نیست")
        if policy.product.archived:
            raise AppError("محصول بایگانی شده و ساخت اشتراک جدید ممکن نیست", 403)
        if not policy.can_create:
            raise AppError("ساخت اشتراک جدید برای این محصول یا همکار مجاز نیست", 403)
        return
    if action in {"increase", "reset_traffic"} and policy.sales_suspended:
        raise AppError("فروش برای این همکار تعلیق شده است", 403)
    required: list[str] = []
    if action in {"increase", "decrease"}:
        if gb_changed:
            required.append(f"allow_{action}_gb")
        if days_changed:
            required.append(f"allow_{action}_days")
    else:
        key = f"allow_{action}"
        if key not in PERMISSIONS:
            raise ValueError(f"unknown operation policy action {action}")
        required.append(key)
    if any(not permission_value(policy.product, key) for key in required):
        raise AppError("این عملیات برای محصول مجاز نیست", 403)


def validate_limits(*, min_order_gb=None, max_order_gb=None, min_order_days=None,
                    max_order_days=None):
    for value in (min_order_gb, max_order_gb):
        if value is not None and (not value.is_finite() or not 0 < value <= MAX_ORDER_GB or gb_to_bytes(value) <= 0):
            raise AppError("حد حجم باید مثبت و در محدودهٔ فنی باشد")
    for value in (min_order_days, max_order_days):
        if value is not None and not 0 < value <= MAX_ORDER_DAYS:
            raise AppError("حد مدت باید مثبت و در محدودهٔ فنی باشد")
    if min_order_gb is not None and max_order_gb is not None and min_order_gb > max_order_gb:
        raise AppError("حداقل حجم نمی‌تواند بیشتر از حداکثر باشد")
    if max_order_gb is not None and max_order_gb < 1:
        raise AppError("حداکثر حجم باید دست‌کم یک گیگابایت باشد تا سفارش معتبر ممکن باشد")
    if min_order_days is not None and max_order_days is not None and min_order_days > max_order_days:
        raise AppError("حداقل مدت نمی‌تواند بیشتر از حداکثر باشد")


def validate_remaining(policy: EffectivePolicy, *, remaining_bytes: int | None = None,
                       remaining_days: int | None = None) -> None:
    """Supply only increased dimensions; create supplies both.

    Volume comparisons are between integer bytes, not rounded display values.
    Day comparisons use the supplied Tehran calendar-date difference, not days_left.
    """
    product = policy.product
    if remaining_bytes is not None:
        if product.min_order_gb is not None and remaining_bytes < gb_to_bytes(product.min_order_gb):
            raise AppError("باقی‌ماندهٔ حجم پس از سفارش کمتر از حداقل محصول است")
        if product.max_order_gb is not None and remaining_bytes > gb_to_bytes(product.max_order_gb):
            raise AppError("باقی‌ماندهٔ حجم پس از سفارش بیشتر از حداکثر محصول است")
    if remaining_days is not None:
        if product.min_order_days is not None and remaining_days < product.min_order_days:
            raise AppError("مدت باقی‌مانده پس از سفارش کمتر از حداقل محصول است")
        if product.max_order_days is not None and remaining_days > product.max_order_days:
            raise AppError("مدت باقی‌مانده پس از سفارش بیشتر از حداکثر محصول است")
