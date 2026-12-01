from anyio import CapacityLimiter
from anyio.lowlevel import RunVar
from fastapi import Depends, Request
from starlette.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.core.deps import get_current_admin, get_current_partner, get_db
from app.models import AdminUser, Partner


_sqlite_authorization = RunVar[CapacityLimiter]("partner_console_sqlite_authorization")


async def _authorize(check, request: Request, db: Session):
    if db.get_bind().dialect.name != "sqlite":
        return await run_in_threadpool(check, request, db)

    # Quota reservation starts a SQLite writer transaction even for reads.
    # Wait here, before taking a thread/connection, so existing deferred
    # readers can finish while the writer is waiting to commit.
    limiter = _sqlite_authorization.get(None)
    if limiter is None:
        limiter = CapacityLimiter(1)
        _sqlite_authorization.set(limiter)
    async with limiter:
        return await run_in_threadpool(check, request, db)


def db_session(db: Session = Depends(get_db)) -> Session:
    return db


async def current_admin(request: Request, db: Session = Depends(get_db)) -> AdminUser:
    return await _authorize(get_current_admin, request, db)


async def current_partner(request: Request, db: Session = Depends(get_db)) -> Partner:
    return await _authorize(get_current_partner, request, db)
