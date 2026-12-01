from fastapi import APIRouter

from app.api.admin import router as admin_router
from app.api.partner import router as partner_router
from app.api.account import router as account_router

from app.api.reporting import router as reporting_router

api = APIRouter()
api.include_router(admin_router)
api.include_router(partner_router)
api.include_router(reporting_router)
api.include_router(account_router)


@api.get("/health")
def health():
    return {"ok": True}
