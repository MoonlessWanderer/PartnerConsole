"""Persistent blocking checks for schema upgrade and multi-worker operation."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Event

import httpx
import pytest
from alembic import command
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import make_engine
from app.models import PanelOperation, Partner, PartnerBanJob, PartnerBanPanelGate, PartnerBanTarget, Subscription
from app.services import partner_ban as batches
from app.services import partner_ban_worker as worker_module
from app.services.partner_ban_worker import PartnerBanWorker
from app.services.subscriptions import Actor, create_subscription
from partner_ban_fixtures import drive_partner_ban, worker_clock
from test_billing import NOW, PanelSim, gateway, jalali, seed
from test_mysql_compatibility import migration_config
from test_stage35 import setup  # noqa: F401


def legacy_fixture(engine, *, direction=True, done=1, existing_lease=True):
    sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    sim = PanelSim()
    with sessions() as db, gateway(sim) as client:
        partner, product = seed(db)
        targets = []
        for index in range(3):
            sub, _, _ = create_subscription(
                db, partner_id=partner.id, product_id=product.id, username=f"legacy_{index}",
                traffic_cap_gb=5, end_date=jalali(date(2026, 6, 20)), note=None,
                actor=Actor("partner", partner.id), gateway=client, now=NOW,
            )
            applied = index < done
            sub.banned = sub.blocked_by_partner_ban = direction if applied else not direction
            sim.users[sub.v2_user_id]["banned"] = int(sub.banned)
            targets.append({"sub_id": sub.id, "panel_id": product.panel_id, "username": sub.username,
                            "v2_user_id": sub.v2_user_id, "traffic_cap_gb": "5", "expired_at": sub.expired_at,
                            "email_domain": sub.email_domain, "plan_id": sub.plan_id, "done": applied})
        partner.banned = True
        payload = json.dumps({"banned": direction, "targets": targets, "actor_type": "admin", "actor_id": 1})
        op = PanelOperation(
            partner_id=partner.id, product_id=product.id, kind="partner_ban", status="pending", payload=payload,
            lease_token="a" * 32 if existing_lease else None,
            lease_until=batches.now_ms() // 1000 + 60 if existing_lease else None,
        )
        db.add(op)
        db.commit()
        return sessions, sim, partner.id, op.id, payload, partner.balance_toman


def exercise_legacy_checkpoint(fixture, monkeypatch, *, direction=True, done=1, existing_lease=True):
    sessions, sim, owner_id, op_id, payload, balance = fixture
    advance = worker_clock(monkeypatch)
    monkeypatch.setattr(worker_module, "CHUNK", 1)
    before = len(sim.updates)
    with sessions() as db:
        old_worker = PartnerBanWorker(lambda _: gateway(sim), interval_ms=0)
        try:
            if existing_lease:
                assert old_worker.step(db) is False
                assert db.get(PartnerBanJob, op_id) is None
                advance(95)
                db.rollback()
            assert old_worker.step(db)
            assert db.get(PartnerBanJob, op_id).cursor == 1
        finally:
            old_worker.close()
    with sessions() as db:
        drive_partner_ban(db, lambda _: gateway(sim))
        job = batches.status_for_partner(db, owner_id)["job"]
        assert job["id"] == op_id and job["total"] == 3
        assert db.get(PanelOperation, op_id).payload == payload
        assert db.get(Partner, owner_id).balance_toman == balance
        targets = db.scalars(select(PartnerBanTarget).where(PartnerBanTarget.operation_id == op_id)
                             .order_by(PartnerBanTarget.subscription_id)).all()
        assert len(targets) == 3
        assert [target.state for target in targets[:done]] == ["unchanged"] * done
        assert len(sim.updates) - before == (3 - done if direction else 0)
        if direction or done == 3:
            assert job["state"] == "completed"
            assert db.get(Partner, owner_id).banned
        else:
            assert job["state"] == "attention" and job["attention"] == 3 - done
            assert db.get(Partner, owner_id).banned
        assert all(target.sent is False for target in targets[:done])


@pytest.mark.parametrize(("direction", "done"), [(True, 0), (True, 1), (True, 3), (False, 1), (False, 3)])
def test_sqlite_upgrade_preserves_legacy_blocking_checkpoints(tmp_path, monkeypatch, direction, done):
    url = f"sqlite:///{(tmp_path / 'legacy-blocking.db').as_posix()}"
    engine = make_engine(url, sqlite_write=True)
    try:
        monkeypatch.setattr(settings, "database_url", url)
        command.upgrade(migration_config(), "0009_account_notices")
        fixture = legacy_fixture(engine, direction=direction, done=done)
        command.upgrade(migration_config(), "head")
        command.upgrade(migration_config(), "head")
        exercise_legacy_checkpoint(fixture, monkeypatch, direction=direction, done=done)
        with pytest.raises(RuntimeError, match="Older workers"):
            command.downgrade(migration_config(), "0009_account_notices")
    finally:
        engine.dispose()


def test_sqlite_empty_job_history_allows_prior_downgrade(tmp_path, monkeypatch):
    url = f"sqlite:///{(tmp_path / 'empty-history.db').as_posix()}"
    monkeypatch.setattr(settings, "database_url", url)
    command.upgrade(migration_config(), "0012_presence_cache")
    command.downgrade(migration_config(), "0009_account_notices")
    command.upgrade(migration_config(), "head")


def test_retry_after_is_persisted_and_other_worker_cannot_bypass_it(setup, monkeypatch):
    sessions, sim, owner_id, ids, balance, _path = setup
    original = sim.handler
    advance = worker_clock(monkeypatch)
    captures = []

    def limited(request):
        if request.url.path.endswith("/user/getUserInfoById"):
            captures.append(batches.now_ms())
            if len(captures) == 1:
                return httpx.Response(429, headers={"Retry-After": "90"}, json={"data": None})
        return original(request)

    sim.handler = limited
    with sessions() as db:
        result = batches.accept(db, partner_id=owner_id, banned=True, actor=Actor("admin", 1))
        drive_partner_ban(db, lambda _: gateway(sim))
        job = batches.status_for_partner(db, owner_id)["job"]
        gate = db.scalar(select(PartnerBanPanelGate))
        assert job["retrying"] == 1 and job["state"] == "retry_wait"
        assert gate.next_request_at >= captures[0] + 90_000
        assert len(captures) == 1
    with sessions() as db:
        advance(45)
        drive_partner_ban(db, lambda _: gateway(sim))
        assert len(captures) == 1
        advance(46)
        drive_partner_ban(db, lambda _: gateway(sim))
        job = batches.status_for_partner(db, owner_id)["job"]
        assert job["id"] == result["job_id"] and job["state"] == "completed" and job["applied"] == 2
        assert len(captures) == 3
        assert db.get(Partner, owner_id).balance_toman == balance


def test_two_workers_share_one_live_request_per_panel_origin(setup, monkeypatch):
    sessions, sim, owner_id, ids, _balance, _path = setup
    original = sim.handler
    entered, release = Event(), Event()
    upstream = []

    def slow(request):
        if request.url.path.endswith("/user/getUserInfoById"):
            upstream.append(int(request.url.params["id"]))
            if len(upstream) == 1:
                entered.set()
                assert release.wait(5)
        return original(request)

    with sessions() as db, gateway(sim) as client:
        first = db.get(Partner, owner_id)
        second = Partner(username="second_worker_scope", password_hash=first.password_hash, balance_toman=100_000)
        db.add(second)
        db.flush()
        product_id = db.get(Subscription, ids[0]).product_id
        second_id = second.id
        create_subscription(
            db, partner_id=second_id, product_id=product_id, username="second_owner_target",
            traffic_cap_gb=5, end_date=jalali(date(2026, 6, 20)), note=None,
            actor=Actor("partner", second_id), gateway=client, now=NOW,
        )
        for owner in (owner_id, second_id):
            batches.accept(db, partner_id=owner, banned=True, actor=Actor("admin", 1))

    sim.handler = slow
    advance = worker_clock(monkeypatch)

    def work():
        with sessions() as db:
            drive_partner_ban(db, lambda _: gateway(sim))

    with ThreadPoolExecutor(max_workers=2) as pool:
        first_worker = pool.submit(work)
        try:
            assert entered.wait(5)
            pool.submit(work).result(timeout=4)
            assert len(upstream) == 1
            with sessions() as db:
                assert batches.status_for_partner(db, second_id)["job"]["state"] == "retry_wait"
        finally:
            release.set()
        first_worker.result(timeout=5)
    advance(100)
    work()
    with sessions() as db:
        assert batches.status_for_partner(db, owner_id)["job"]["applied"] == 2
        assert batches.status_for_partner(db, second_id)["job"]["applied"] == 1
        assert sorted(upstream) == [1, 2, 3]


def test_upstream_independent_ban_with_outdated_local_flag_stays_independent(setup):
    sessions, sim, owner_id, ids, _balance, _path = setup
    sim.users[2]["banned"] = 1
    with sessions() as db:
        batches.accept(db, partner_id=owner_id, banned=True, actor=Actor("admin", 1))
        drive_partner_ban(db, lambda _: gateway(sim))
        assert db.get(Subscription, ids[1]).banned and not db.get(Subscription, ids[1]).blocked_by_partner_ban
        batches.accept(db, partner_id=owner_id, banned=False, actor=Actor("admin", 1))
        drive_partner_ban(db, lambda _: gateway(sim))
        assert sim.users[1]["banned"] == 0
        assert sim.users[2]["banned"] == 1 and db.get(Subscription, ids[1]).banned


def test_repeated_subscription_ban_covers_new_purchase_and_keeps_original_attribution(setup):
    sessions, sim, owner_id, ids, _balance, _path = setup
    actor = Actor("admin", 1)
    with sessions() as db, gateway(sim) as client:
        first = batches.accept(db, partner_id=owner_id, banned=True, actor=actor)
        drive_partner_ban(db, lambda _: gateway(sim))
        assert not db.get(Partner, owner_id).banned
        extra, _, _ = create_subscription(
            db, partner_id=owner_id, product_id=db.get(Subscription, ids[0]).product_id, username="added_after_batch",
            traffic_cap_gb=5, end_date=jalali(date(2026, 6, 20)), note=None,
            actor=Actor("partner", owner_id), gateway=client, now=NOW,
        )
        extra_id = extra.v2_user_id
        db.commit()
        repeat = batches.accept(db, partner_id=owner_id, banned=True, actor=actor)
        assert repeat["job_id"] != first["job_id"]
        drive_partner_ban(db, lambda _: gateway(sim))
        assert sim.users[extra_id]["banned"] == 1
        batches.accept(db, partner_id=owner_id, banned=False, actor=actor)
        batches.set_account_ban(db, owner_id, True)
        drive_partner_ban(db, lambda _: gateway(sim))
        assert batches.status_for_partner(db, owner_id)["job"]["state"] == "completed"
        assert db.get(Partner, owner_id).banned
        assert all(user["banned"] == 0 for user in sim.users.values())
