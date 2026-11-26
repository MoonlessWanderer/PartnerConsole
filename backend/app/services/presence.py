"""Scoped read model for authenticated links on the configured V2Board inbound."""
from datetime import datetime, timezone
from pathlib import Path
from time import time_ns

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session, joinedload

from app.core.config import settings
from app.models import Panel, PresenceCache, PresenceObservation, Product, Subscription
from app.services.present import present_subscription, unsupported_presence

SOURCE = "v2board_node_active_links"
TTL_MS = 15_000


def configured_paths() -> tuple[Path, Path] | None:
    source, bindings = settings.presence_snapshot_file, settings.presence_bindings_file
    if not source and not bindings:
        return None
    paths = Path(source), Path(bindings)
    if not all(path.is_absolute() for path in paths) or paths[0] == paths[1]:
        raise ValueError("Presence requires two distinct absolute file paths")
    return paths


def clock_ms() -> int:
    return time_ns() // 1_000_000


def _utc_string(value: int) -> str:
    return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat()


def _observation_scope(cache: PresenceCache):
    return and_(
        PresenceObservation.snapshot_ms == cache.source_observed_ms,
        PresenceObservation.subscription_id == Subscription.id,
        PresenceObservation.partner_id == Subscription.partner_id,
        PresenceObservation.product_id == Subscription.product_id,
        PresenceObservation.v2_user_id == Subscription.v2_user_id,
        PresenceObservation.username == Subscription.username,
        PresenceObservation.subscription_created_at == Subscription.created_at,
        Subscription.product_id.in_(
            select(Product.id).join(Panel, Panel.id == Product.panel_id).where(
                Panel.id == cache.panel_id, Panel.base_url == cache.panel_origin, Panel.status != "disabled"
            )
        ),
    )


class PresenceRead:
    def __init__(self, db: Session):
        self.db = db
        self.enabled = configured_paths() is not None
        cache = db.get(PresenceCache, 1) if self.enabled else None
        self.cache = cache if cache is not None and cache.source_observed_ms is not None else None
        self.fresh = self.cache is not None and -2000 <= clock_ms() - self.cache.source_observed_ms <= TTL_MS

    def _view(self, status: str, coverage: str, *, has_observation: bool = False) -> dict:
        if not self.enabled:
            return unsupported_presence()
        cache = self.cache if has_observation else None
        return {
            "status": status,
            "source": SOURCE if cache else None,
            "source_observed_at": _utc_string(cache.source_observed_ms) if cache else None,
            "collected_at": _utc_string(cache.collected_ms) if cache else None,
            "valid_until": _utc_string(cache.source_observed_ms + TTL_MS) if cache else None,
            "coverage": coverage,
        }

    def summary(self, conditions, total: int) -> dict:
        known = online = 0
        if self.cache:
            known, online = self.db.execute(
                select(func.count(), func.coalesce(func.sum(case((PresenceObservation.active.is_(True), 1), else_=0)), 0))
                .select_from(PresenceObservation)
                .join(Subscription, _observation_scope(self.cache))
                .where(*conditions)
            ).one()
        coverage = ("complete" if total == known else "partial") if known else "unavailable"
        if not known:
            status = "unknown"
        elif not self.fresh:
            status = "stale"
        elif online:
            status = "online"
        else:
            status = "offline" if coverage == "complete" else "unknown"
        return {
            **self._view(status, coverage, has_observation=bool(known)),
            "online_count": int(online) if self.fresh and (online or coverage == "complete") else None,
        }

    def for_rows(self, rows) -> dict[int, dict]:
        matched = {}
        if rows and self.cache:
            matched = dict(self.db.execute(
                select(PresenceObservation.subscription_id, PresenceObservation.active)
                .select_from(PresenceObservation)
                .join(Subscription, _observation_scope(self.cache))
                .where(Subscription.id.in_([row.id for row in rows]))
            ).tuples().all())
        result = {}
        for row in rows:
            if row.id in matched:
                status = ("online" if matched[row.id] else "offline") if self.fresh else "stale"
                result[row.id] = self._view(status, "complete", has_observation=True)
            elif self.cache and row.product.panel_id != self.cache.panel_id:
                result[row.id] = unsupported_presence()
            else:
                result[row.id] = self._view("unknown", "unavailable")
        return result


def summary(db: Session, owner_id: int | None, total: int) -> dict:
    conditions = () if owner_id is None else (Subscription.partner_id == owner_id,)
    return PresenceRead(db).summary(conditions, total)


def subscription_page(db: Session, conditions, limit: int, offset: int, *, online_only: bool) -> dict:
    presence = PresenceRead(db)
    if online_only and not presence.enabled:
        return {"items": [], "total": None, "presence": unsupported_presence()}
    total = db.scalar(select(func.count()).select_from(Subscription).where(*conditions)) or 0
    scoped = presence.summary(conditions, total)
    if not presence.enabled:
        scoped = unsupported_presence()
    if online_only and not scoped["online_count"]:
        return {"items": [], "total": scoped["online_count"], "presence": scoped}
    query = select(Subscription).where(*conditions).options(
        joinedload(Subscription.partner), joinedload(Subscription.product).joinedload(Product.panel),
    )
    if online_only:
        query = query.join(PresenceObservation, _observation_scope(presence.cache)).where(
            PresenceObservation.active.is_(True)
        )
        total = scoped["online_count"]
    rows = db.scalars(query.order_by(Subscription.id.desc()).limit(limit).offset(offset)).unique().all()
    by_id = presence.for_rows(rows)
    return {
        "items": [{**present_subscription(row), "presence": by_id[row.id]} for row in rows],
        "total": total,
        "presence": scoped,
    }


def for_subscription(db: Session, sub: Subscription) -> dict:
    return PresenceRead(db).for_rows([sub])[sub.id]
