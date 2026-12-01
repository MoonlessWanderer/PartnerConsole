"""Helpers for explicitly driving the separate worker in controlled tests."""

from app.services import partner_ban
from app.services.partner_ban import accept
from app.services.partner_ban_worker import PartnerBanWorker


def drive_partner_ban(db, factory, *, steps=1000):
    worker = PartnerBanWorker(factory, interval_ms=0)
    try:
        for _ in range(steps):
            if not worker.step(db):
                return
        raise AssertionError("test worker exceeded its checkpoint budget")
    finally:
        worker.close()


def set_partner_ban(db, *, partner_id, banned, actor, gateway_factory):
    result = accept(db, partner_id=partner_id, banned=banned, actor=actor)
    drive_partner_ban(db, gateway_factory)
    return result


def worker_clock(monkeypatch):
    real = partner_ban.now_ms
    offset = 0

    def advance(seconds):
        nonlocal offset
        offset += int(seconds * 1000)

    monkeypatch.setattr(partner_ban, "now_ms", lambda: real() + offset)
    return advance
