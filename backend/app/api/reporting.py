"""Role-scoped read models; these routes never invoke a panel or alter money."""
from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.deps import current_admin, current_partner
from app.core.deps import get_db
from app.models import PanelOperation, Partner, PartnerProductCredit, Product, Subscription, WalletLedger
from app.services import reporting

router = APIRouter()


def role_router(role: str):
    sub = APIRouter(prefix=f"/{role}")
    authenticate = current_admin if role == "admin" else current_partner
    admin = role == "admin"

    def owner(user, partner_id=None):
        return partner_id if admin else user.id

    @sub.get("/home-summary")
    def summary(db: Session = Depends(get_db), user=Depends(authenticate)):
        return reporting.home_summary(db, owner(user))

    @sub.get("/reports")
    def report(db: Session = Depends(get_db), user=Depends(authenticate), partner_id: int | None = None,
               product_id: int | None = None, start: str | None = None, end: str | None = None,
               limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0)):
        return reporting.report(db, owner(user, partner_id), product_id, start, end, limit, offset, admin=admin)

    @sub.get("/finance/options")
    def options(db: Session = Depends(get_db), user=Depends(authenticate)):
        product_query = select(Product.id, Product.name).order_by(Product.name)
        if not admin:
            product_query = product_query.where(or_(
                Product.id.in_(select(WalletLedger.product_id).where(WalletLedger.partner_id == user.id)),
                Product.id.in_(select(PanelOperation.product_id).where(PanelOperation.partner_id == user.id)),
                Product.id.in_(select(PartnerProductCredit.product_id).where(PartnerProductCredit.partner_id == user.id)),
                Product.id.in_(select(Subscription.product_id).where(Subscription.partner_id == user.id)),
            ))
        return {"products": [{"id": row.id, "name": row.name} for row in db.execute(product_query)],
                "partners": [{"id": row.id, "name": row.username} for row in db.execute(select(Partner.id, Partner.username).order_by(Partner.username))] if admin else []}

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
