"""Actual b78 service and Alembic upgrade, followed by the new review API."""

import io
import json
import os
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import pytest
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import sessionmaker

from app.api import admin
from app.core.config import settings
from app.core.database import make_engine
from app.core.errors import AppError
from app.main import app_error_handler
from app.models import (AdminUser, Panel, PanelOperation, Partner, PartnerBanDecision, PartnerBanJob, PartnerBanTarget,
                        PartnerProductCredit, Subscription, WalletLedger)
from app.services import partner_ban as batches
from app.services import partner_ban_worker as worker_module
from app.services.partner_ban_worker import PartnerBanWorker
from partner_ban_fixtures import drive_partner_ban
from test_billing import PanelSim, gateway
from test_mysql_compatibility import migration_config, migration_head

OLD = "b78ce142d74cd249d340edcb7a3ef04b134403fe"
LEGACY_CASES = ("completed", "pending_ban", "pending_unban", "panel_refreshed")


@pytest.fixture(scope="module")
def old_ban_checkout(tmp_path_factory):
    location = tmp_path_factory.mktemp("b78-code")
    repo = Path(__file__).resolve().parents[3]
    archive = subprocess.check_output(["git", "-C", str(repo), "archive", "--format=zip", OLD, "backend", "dev/tests/backend"])
    with zipfile.ZipFile(io.BytesIO(archive)) as source:
        source.extractall(location)
    return location


def _seed_old(checkout, url, method, directory):
    state = directory / "isolated-simulator.json"
    old_tests = checkout / "dev/tests/backend"
    env = {**os.environ, "DATABASE_URL": url, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1",
           "PYTHONPATH": os.pathsep.join(str(path) for path in (checkout / "backend", old_tests)),
           "LEGACY_RUN_DIR": str(directory)}
    script = Path(__file__).with_name("legacy_b78_fixture.py").resolve()
    result = subprocess.run([sys.executable, "-B", "-P", str(script), method, str(state)],
                            env=env, cwd=checkout / "backend", capture_output=True, text=True, encoding="utf-8", timeout=40)
    assert result.returncode == 0, (result.stdout + result.stderr).replace(url, "<isolated database>")
    return json.loads(state.read_text(encoding="utf-8"))


def _app_with_fixture_admin(sessions):
    app = FastAPI()
    app.include_router(admin.router, prefix="/api")
    app.add_exception_handler(AppError, app_error_handler)

    def fixture_db():
        with sessions() as db:
            yield db
            db.commit()

    app.dependency_overrides[admin.get_db] = fixture_db
    app.dependency_overrides[admin.current_admin] = lambda: AdminUser(id=1)
    return app


def run_upgrade_review_case(old_checkout, url, method, tmp_path, monkeypatch):
    old = _seed_old(old_checkout, url, method, tmp_path)
    sim = PanelSim()
    sim.users = {int(key): value for key, value in old["users"].items()}
    identity_fields = ("id", "email", "uuid", "plan_id", "transfer_enable", "expired_at")
    previous_remote = {key: tuple(user[field] for field in identity_fields) for key, user in sim.users.items()}
    old_ids = sorted(int(key) for key in old["old_jobs"])
    owner_id, ids = old["owner"], old["ids"]
    monkeypatch.setattr(settings, "database_url", url)
    monkeypatch.setattr(worker_module, "CHUNK", 1)
    command.upgrade(migration_config(), "head")
    command.upgrade(migration_config(), "head")
    engine = make_engine(url, sqlite_write=True)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    base = f"/api/admin/partners/{owner_id}"

    def drive():
        with sessions() as db:
            drive_partner_ban(db, lambda _: gateway(sim))

    try:
        with TestClient(_app_with_fixture_admin(sessions)) as http:
            def view():
                response = http.get(base + "/ban-job")
                assert response.status_code == 200, response.text
                return response.json()

            def request(direction):
                response = http.post(base + "/subscription-" + direction, json={"mode": "background"})
                assert response.status_code == 202, response.text
                return response.json()["job_id"]

            def decision(job_id, sub_id, action, *, invalid=False):
                status = view()
                assert status["banned"] is True
                issue = next(item for item in status["job"]["issues"] if item["subscription_id"] == sub_id)
                ref = issue["review"]["ref"]
                path = f"{base}/ban-job/{job_id}/targets/{sub_id}/resolve"
                body = {"review_ref": ref, "action": action, "note": "Isolated operator decision for an exact target"}
                assert http.post(path, json={**body, "review_ref": "1" * 32}).status_code == 409
                result = http.post(path, json=body)
                assert result.status_code == 202, result.text
                assert http.post(path, json=body).status_code == 202
                assert http.post(path, json={**body, "action": "keep" if action == "unban" else "unban"}).status_code == 409
                if invalid:
                    # Recreate the remote account after authorization. The worker
                    # must reject the approval before posting any panel update.
                    label = sim.users[issue["review"]["remote_user_id"]]
                    old_uuid = label["uuid"]
                    label["uuid"] = "replacement-fixture"
                    count = len(sim.updates)
                    drive()
                    assert len(sim.updates) == count
                    assert view()["job"]["state"] == "attention"
                    label["uuid"] = old_uuid
                    assert http.post(f"{base}/ban-job/{job_id}/retry").status_code == 202
                    drive()
                    with sessions() as db:
                        assert db.get(PartnerBanDecision, (job_id, sub_id, ref)).outcome == "invalidated"
                    return
                drive()

            if method == "pending_ban":
                # Stop after one persisted import target and recreate the worker.
                assert request("ban") == old_ids[-1]
                with sessions() as db:
                    worker = PartnerBanWorker(lambda _: gateway(sim), interval_ms=0)
                    try:
                        assert worker.step(db)
                        assert db.get(PartnerBanJob, old_ids[-1]).cursor == 1
                    finally:
                        worker.close()
                drive()
                assert len(sim.updates) == 1 and sim.updates[0]["id"] == 3
                decision(old_ids[-1], ids[1], "keep")
                assert view()["job"]["state"] == "completed"

            if method == "panel_refreshed":
                # A real product health check touches metadata without moving the panel.
                with sessions() as db:
                    panel_id = db.get(Subscription, ids[0]).product.panel_id
                monkeypatch.setattr(admin, "client_for_panel", lambda _: gateway(sim))
                health = http.post(f"/api/admin/panels/{panel_id}/test")
                assert health.status_code == 200 and health.json()["ok"]
                with sessions() as db:
                    assert db.get(Panel, panel_id).updated_at > db.get(PanelOperation, old_ids[0]).created_at
                original_user = sim.users[3].copy()
                sim.users[3].update(created_at=int(datetime.now(timezone.utc).timestamp()) + 60, uuid="recreated")

            job_id = request("unban")
            if method == "pending_unban":
                assert job_id == old_ids[-1]
            else:
                assert job_id not in old_ids
            before = len(sim.updates)
            drive()
            status = view()
            assert status["job"]["state"] == "attention" and status["banned"]
            if method == "completed":
                assert status["job"]["attention"] == 3 and len(sim.updates) == before
                decision(job_id, ids[0], "unban", invalid=True)
                decision(job_id, ids[0], "unban")
            elif method == "pending_ban":
                assert status["job"]["attention"] == 1
                decision(job_id, ids[0], "unban")
            elif method == "panel_refreshed":
                issues = {item["subscription_id"]: item for item in status["job"]["issues"]}
                assert status["job"]["attention"] == 3
                assert issues[ids[2]]["review"] is None and issues[ids[2]]["reason"] == worker_module.MISMATCH
                for sub_id in ids[:2]:
                    review = issues[sub_id]["review"]
                    assert review and not review["can_unban"]
                    assert issues[sub_id]["reason"] == worker_module.HISTORICAL_DESTINATION
                    denied = http.post(f"{base}/ban-job/{job_id}/targets/{sub_id}/resolve",
                                       json={"review_ref": review["ref"], "action": "unban", "note": "Check safe denial"})
                    assert denied.status_code == 409
                    decision(job_id, sub_id, "keep")
                assert view()["banned"] is True and len(sim.updates) == before
                sim.users[3] = original_user
                assert http.post(f"{base}/ban-job/{job_id}/retry").status_code == 202
                drive()
                decision(job_id, ids[2], "keep")
            if method in ("completed", "pending_unban"):
                decision(job_id, ids[1], "keep")
                decision(job_id, ids[2], "unban")
            final = view()
            assert final["job"]["id"] == job_id and final["job"]["state"] == "completed" and final["banned"]
            assert not http.put(base + "/account-access/unban").json()["banned"]
            assert view()["job"]["id"] == job_id
            expected_closed = [1, 1, 1, 1] if method == "panel_refreshed" else [0, 1, 0, 1]
            assert [row["banned"] for row in sim.users.values()] == expected_closed
            expected_writes = {"completed": [1, 3], "pending_ban": [3, 1], "pending_unban": [3], "panel_refreshed": []}
            assert [row["id"] for row in sim.updates[before:]] == expected_writes[method]
            if method == "panel_refreshed":
                assert final["job"]["preserved"] == 3 and final["job"]["applied"] == 0
            assert {key: tuple(user[field] for field in identity_fields) for key, user in sim.users.items()} == previous_remote
        with sessions() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == migration_head()
            assert db.get(Partner, owner_id).balance_toman == old["wallet"]
            ledger = db.scalars(select(WalletLedger).order_by(WalletLedger.id)).all()
            assert [[row.id, row.partner_id, row.asset, str(row.amount), row.reason,
                     row.product_id, row.subscription_id, row.actor_type, row.actor_id] for row in ledger] == old["ledger"]
            credits = db.scalars(select(PartnerProductCredit).order_by(PartnerProductCredit.id)).all()
            assert [[row.id, row.partner_id, row.product_id, str(row.credit_gb), row.credit_days]
                    for row in credits] == old["credits"]
            assert [db.get(Subscription, sub_id).banned for sub_id in ids] == [bool(value) for value in expected_closed]
            assert all(not db.get(Subscription, sub_id).blocked_by_partner_ban for sub_id in ids)
            for operation_id, recorded in old["old_jobs"].items():
                assert db.get(PanelOperation, int(operation_id)).payload == recorded["payload"]
            assert db.get(PartnerBanJob, job_id).source_ban_id == old_ids[0]
            if method != "pending_ban":
                assert db.get(PartnerBanTarget, (job_id, ids[1])).initial_remote_banned is True
            if method == "panel_refreshed":
                decisions = db.scalars(select(PartnerBanDecision).where(PartnerBanDecision.operation_id == job_id)).all()
                assert len(decisions) == 3 and all(row.outcome == "preserved" for row in decisions)
                assert all(db.get(PartnerBanTarget, (job_id, sub_id)).initial_remote_banned is True for sub_id in ids[:3])

                start_id = max(ids) + 1
                for sub_id in range(start_id, start_id + 13):
                    db.add(PartnerBanTarget(operation_id=job_id, subscription_id=sub_id, panel_id=0, user_id=0,
                                            email="", origin_key="", destination="", initial_local_banned=False,
                                            state="attention", review_ref="e" * 32 if sub_id == start_id + 12 else None))
                db.flush()
                assert batches.issue_sample(db, job_id)[0]["subscription_id"] == start_id + 12
    finally:
        engine.dispose()


@pytest.mark.parametrize("method", LEGACY_CASES)
def test_b78_sqlite_upgrade_and_safe_target_decision(old_ban_checkout, tmp_path, monkeypatch, method):
    url = f"sqlite:///{(tmp_path / 'legacy-before-upgrade.db').as_posix()}"
    run_upgrade_review_case(old_ban_checkout, url, method, tmp_path, monkeypatch)
