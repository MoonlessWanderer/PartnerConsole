"""Role-scoped read models; these routes never invoke a panel or alter money."""
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import current_admin, current_partner
from app.core.deps import get_db
from app.core.search import contains_text
from app.models import PanelOperation, Partner, PartnerProductCredit, Product, Subscription, WalletLedger
from app.services import presence, reporting
from app.services.partner_directory import partner_search

router = APIRouter()


def role_router(role: str):
    sub = APIRouter(prefix=f"/{role}")
    authenticate = current_admin if role == "admin" else current_partner
    admin = role == "admin"

    def owner(user, partner_id=None):
        return partner_id if admin else user.id

    @sub.get("/home-summary")
    def summary(db: Session = Depends(get_db), user=Depends(authenticate)):
        result = reporting.home_summary(db, owner(user))
        result["presence"] = presence.summary(db, owner(user), result["subscription_count"])
        return result

    @sub.get("/home-summary/presence")
    def home_presence(db: Session = Depends(get_db), user=Depends(authenticate)):
        owner_id = owner(user)
        query = select(func.count()).select_from(Subscription)
        if owner_id is not None:
            query = query.where(Subscription.partner_id == owner_id)
        return presence.summary(db, owner_id, db.scalar(query) or 0)

    @sub.get("/reports")
    def report(db: Session = Depends(get_db), user=Depends(authenticate), partner_id: int | None = None,
               product_id: int | None = None, start: str | None = None, end: str | None = None,
               limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0, le=2147483647),
               partner_limit: int = Query(20, ge=1, le=100), partner_offset: int = Query(0, ge=0, le=2147483647),
               partner_q: str = Query("", max_length=120), product_limit: int = Query(20, ge=1, le=100),
               product_offset: int = Query(0, ge=0, le=2147483647), product_q: str = Query("", max_length=120)):
        return reporting.report(db, owner(user, partner_id), product_id, start, end, limit, offset, admin=admin,
                                partner_limit=partner_limit, partner_offset=partner_offset, partner_q=partner_q,
                                product_limit=product_limit, product_offset=product_offset, product_q=product_q)

    @sub.get("/finance/options")
    def options(kind: Literal["partner", "product"], db: Session = Depends(get_db), user=Depends(authenticate),
                q: str = Query("", max_length=120), limit: int = Query(20, ge=1, le=100),
                offset: int = Query(0, ge=0, le=2147483647), selected_id: int | None = Query(None, ge=1, le=2147483647)):
        name_filter = None
        q = q.strip()
        if kind == "partner":
            if not admin:
                return {"items": [], "total": 0, "selected": None}
            identity, name = Partner.id, Partner.username
            applicable = select(identity, name.label("name"))
            if q:
                name_filter = partner_search(q)
        else:
            identity, name = Product.id, Product.name
            applicable = select(identity, name.label("name"))
            if not admin:
                applicable = applicable.where(or_(
                    Product.id.in_(select(WalletLedger.product_id).where(WalletLedger.partner_id == user.id)),
                    Product.id.in_(select(PanelOperation.product_id).where(PanelOperation.partner_id == user.id)),
                    Product.id.in_(select(PartnerProductCredit.product_id).where(PartnerProductCredit.partner_id == user.id)),
                    Product.id.in_(select(Subscription.product_id).where(Subscription.partner_id == user.id)),
                ))
            if q:
                name_filter = contains_text(name, q)
        matching = applicable.where(name_filter) if name_filter is not None else applicable
        total = db.scalar(select(func.count()).select_from(matching.subquery()))
        rows = db.execute(matching.order_by(name, identity).limit(limit).offset(offset)).mappings()
        selected = db.execute(applicable.where(identity == selected_id)).mappings().one_or_none() if selected_id is not None else None
        return {"items": [dict(row) for row in rows], "total": total, "selected": dict(selected) if selected else None}

    @sub.get("/finance/ledger")
    def ledger(db: Session = Depends(get_db), user=Depends(authenticate), partner_id: int | None = None,
               product_id: int | None = None, asset: str | None = None, reason: str | None = None,
               start: str | None = None, end: str | None = None, limit: int = Query(25, ge=1, le=200), offset: int = Query(0, ge=0)):
        return reporting.ledger(db, owner(user, partner_id), product_id, asset, reason, start, end, limit, offset)

    @sub.get("/finance/receipts/operation/{operation_id}")
    def operation_receipt(operation_id: int, db: Session = Depends(get_db), user=Depends(authenticate)):
        return reporting.get_operation_receipt(db, operation_id, owner(user))

    @sub.get("/finance/receipts/ledger/{ledger_id}")
    def ledger_receipt(ledger_id: int, db: Session = Depends(get_db), user=Depends(authenticate)):
        return reporting.get_ledger_receipt(db, ledger_id, owner(user))

    @sub.get("/finance/timeline")
    def timeline(db: Session = Depends(get_db), user=Depends(authenticate), partner_id: int | None = None,
                 subscription_id: int | None = None, limit: int = Query(20, ge=1, le=100)):
        return reporting.timeline(db, owner(user, partner_id), subscription_id, limit)

    @sub.get("/notifications")
    def notifications(db: Session = Depends(get_db), user=Depends(authenticate), limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        return reporting.notifications(db, role, user.id, limit, offset)

    @sub.post("/notifications/{event_key}/read")
    def mark_notification(event_key: str, db: Session = Depends(get_db), user=Depends(authenticate)):
        return reporting.mark_notification(db, role, user.id, event_key)

    return sub


router.include_router(role_router("admin"))
router.include_router(role_router("partner"))
