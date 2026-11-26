"""Collect a bounded node snapshot outside API requests, using a fenced DB lease."""
import argparse
import logging
import os
import secrets
import signal
import stat
from datetime import timezone
from pathlib import Path
from threading import Event
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import delete, insert, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal
from app.models import Panel, PresenceCache, PresenceObservation, Product, Subscription
from app.services.bootstrap import require_database_ready
from app.services.presence import TTL_MS, clock_ms, configured_paths

FILE_LIMIT = 4 * 1024 * 1024
USER_LIMIT = 25_000
BATCH_SIZE = 400
LEASE_MS = 12_000
AUTH_TTL_MS = 140_000
POLL_SECONDS = 2.5
LOGGER = logging.getLogger("partner.presence")

Identifier = Annotated[int, Field(gt=0, le=2**31 - 1)]
Timestamp = Annotated[int, Field(gt=0, le=2**63 - 1)]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class Record(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class SourceUser(Record):
    id: Identifier
    identity_sha256: Digest
    active: bool


class Snapshot(Record):
    version: Literal[1]
    node_id: Identifier
    source_observed_ms: Timestamp
    authorized_ms: Timestamp
    users: list[SourceUser] = Field(max_length=USER_LIMIT)


class Binding(Record):
    subscription_id: Identifier
    partner_id: Identifier
    product_id: Identifier
    v2_user_id: Identifier
    username: str = Field(min_length=1, max_length=32)
    created_at: AwareDatetime
    identity_sha256: Digest


class Bindings(Record):
    version: Literal[1]
    panel_id: Identifier
    panel_origin: str = Field(min_length=1, max_length=300)
    node_id: Identifier
    users: list[Binding] = Field(max_length=USER_LIMIT)


def _read(path: Path, model):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022 or info.st_size > FILE_LIMIT:
            raise ValueError("Unsafe presence file")
        data = stream.read(FILE_LIMIT + 1)
    if len(data) > FILE_LIMIT:
        raise ValueError("Presence file exceeds the read limit")
    return model.model_validate_json(data)


def _unique(rows, key):
    mapped = {key(row): row for row in rows}
    if len(mapped) != len(rows):
        raise ValueError("Ambiguous presence identity")
    return mapped


def _lease(db: Session, snapshot_ms: int, token: str) -> bool:
    now = clock_ms()
    changed = db.execute(update(PresenceCache).where(
        PresenceCache.id == 1,
        PresenceCache.lease_until_ms <= now,
        or_(PresenceCache.source_observed_ms.is_(None), PresenceCache.source_observed_ms < snapshot_ms),
    ).values(lease_token=token, lease_until_ms=now + LEASE_MS)).rowcount
    db.commit()
    return changed == 1


def _observations(db: Session, bindings: Bindings, source: dict[int, SourceUser], snapshot_ms: int):
    distinct = _unique(bindings.users, lambda row: row.subscription_id)
    _unique(bindings.users, lambda row: row.v2_user_id)
    eligible = [row for row in distinct.values()
                if row.v2_user_id in source and source[row.v2_user_id].identity_sha256 == row.identity_sha256]
    panel_exists = db.scalar(select(Panel.id).where(
        Panel.id == bindings.panel_id, Panel.base_url == bindings.panel_origin, Panel.status != "disabled"
    ))
    if panel_exists is None:
        raise ValueError("Configured panel identity is unavailable")
    for start in range(0, len(eligible), BATCH_SIZE):
        batch = {row.subscription_id: row for row in eligible[start:start + BATCH_SIZE]}
        observations = []
        rows = db.execute(
            select(Subscription.id, Subscription.partner_id, Subscription.product_id, Subscription.v2_user_id,
                   Subscription.username, Subscription.created_at)
            .join(Product, Product.id == Subscription.product_id)
            .where(Subscription.id.in_(batch), Product.panel_id == bindings.panel_id)
        )
        for row in rows:
            expected = batch[row.id]
            created = row.created_at.replace(tzinfo=timezone.utc) if row.created_at.tzinfo is None else row.created_at
            if (row.partner_id, row.product_id, row.v2_user_id, row.username, created) != (
                expected.partner_id, expected.product_id, expected.v2_user_id, expected.username, expected.created_at
            ):
                continue
            observations.append(dict(snapshot_ms=snapshot_ms, subscription_id=row.id, partner_id=row.partner_id,
                                     product_id=row.product_id, v2_user_id=row.v2_user_id, username=row.username,
                                     subscription_created_at=row.created_at, active=source[row.v2_user_id].active))
        if observations:
            db.execute(insert(PresenceObservation), observations)


def collect(db: Session, snapshot: Snapshot, bindings: Bindings) -> bool:
    snapshot_ms = snapshot.source_observed_ms
    if (snapshot.node_id != bindings.node_id or not -2000 <= clock_ms() - snapshot_ms <= TTL_MS
            or not 0 <= snapshot_ms - snapshot.authorized_ms <= AUTH_TTL_MS):
        raise ValueError("Unfresh or wrong node observation")
    source = _unique(snapshot.users, lambda row: row.id)
    token = secrets.token_hex(16)
    if not _lease(db, snapshot_ms, token):
        return False
    try:
        current = db.scalar(select(PresenceCache.source_observed_ms).where(PresenceCache.id == 1))
        _observations(db, bindings, source, snapshot_ms)
        now = clock_ms()
        changed = db.execute(update(PresenceCache).where(
            PresenceCache.id == 1, PresenceCache.lease_token == token, PresenceCache.lease_until_ms > now,
            or_(PresenceCache.source_observed_ms.is_(None), PresenceCache.source_observed_ms < snapshot_ms),
        ).values(panel_id=bindings.panel_id, panel_origin=bindings.panel_origin,
                 source_observed_ms=snapshot_ms, collected_ms=now, lease_token=None, lease_until_ms=0)).rowcount
        if changed != 1:
            db.rollback()
            return False
        if current is not None:
            # Keep the previous generation for a short read already in progress.
            db.execute(delete(PresenceObservation).where(PresenceObservation.snapshot_ms < current))
        db.commit()
        return True
    except Exception:
        db.rollback()
        db.execute(update(PresenceCache).where(PresenceCache.id == 1, PresenceCache.lease_token == token)
                   .values(lease_token=None, lease_until_ms=0))
        db.commit()
        raise


def _poll(paths: tuple[Path, Path], stop: Event) -> None:
    seen = None
    unavailable = None
    while not stop.is_set():
        try:
            stamp = tuple((info.st_ino, info.st_mtime_ns) for info in (path.stat() for path in paths))
            if stamp != seen:
                snapshot, bindings = _read(paths[0], Snapshot), _read(paths[1], Bindings)
                with SessionLocal() as db:
                    if collect(db, snapshot, bindings):
                        seen = stamp
                        if unavailable:
                            LOGGER.info("presence source recovered")
                        unavailable = None
        except Exception as error:
            name = type(error).__name__
            if unavailable != name:
                LOGGER.warning("presence source unavailable (%s)", name)
                unavailable = name
        stop.wait(POLL_SECONDS)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--is-enabled", action="store_true")
    args = parser.parse_args()
    try:
        paths = configured_paths()
    except ValueError:
        return 2
    if args.is_enabled:
        return 0 if paths else 1
    if not paths:
        return 0
    logging.basicConfig(level=logging.INFO)
    settings.validate_security()
    require_database_ready()
    stop = Event()

    def request_stop(_signum, _frame):
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    LOGGER.info("presence collector ready")
    _poll(paths, stop)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
