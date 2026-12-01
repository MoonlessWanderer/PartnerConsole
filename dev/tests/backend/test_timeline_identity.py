"""Subscription timeline follows the live FK across real API lifecycle operations."""
from contextlib import contextmanager
from decimal import Decimal
import json

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import make_engine
from app.models import PanelOperation, Subscription, WalletLedger
from local_http import local_server
from test_stage6_http import (
    PASSWORD, api_env, confirmed, confirmed_adjust, create, deletion_panel, login, payload, prepare,
)

SUBSCRIPTIONS = "/api/partner/subscriptions"


@contextmanager
def start_api(tmp_path, env):
    with (local_server(tmp_path, "app.main:app", env=env) as (url, _),
          httpx.Client(base_url=url, trust_env=False, timeout=15) as api):
        yield api


def timeline(api, role, headers, subscription_id=None):
    params = {} if subscription_id is None else {"subscription_id": subscription_id}
    response = api.get(f"/api/{role}/finance/timeline", headers=headers, params=params)
    return {entry["id"]: entry for entry in payload(response)["items"] if entry["source"] == "operation"}


def journal(engine, username):
    with Session(engine) as db:
        return {operation.kind: operation for operation in db.scalars(
            select(PanelOperation).where(PanelOperation.username == username)
        )}


def create_other(api, admin):
    other = payload(api.post("/api/admin/partners", headers=admin, json={
        "username": "timeline_other_shop", "password": PASSWORD,
    }))
    payload(confirmed_adjust(api, f"/api/admin/partners/{other['id']}/adjust", headers=admin,
                             json={"asset": "toman", "amount": 100_000}))
    return login(api, "partner", other["username"])


def run_subscription_timeline_lifecycle(tmp_path, deletion_panel, env, engine, *, reuses_id):
    lab_url, panel = deletion_panel
    with start_api(tmp_path, env) as api:
        admin, owner, _, product_id = prepare(api, lab_url)
        other = create_other(api, admin)
        original = create(api, owner, product_id, "timeline_original")
        original_id = original["id"]
        original_path = f"{SUBSCRIPTIONS}/{original_id}"
        payload(confirmed(api, owner, original_path + "/increase", "increase",
                          {"traffic_cap_gb": "15"}, sub_id=original_id))
        ongoing = timeline(api, "partner", owner, original_id)
        assert {entry["kind"] for entry in ongoing.values()} == {"create", "increase"}
        assert timeline(api, "partner", other, original_id) == {}

        old_ops = journal(engine, original["username"])
        old_purchase = old_ops["create"]
        purchase_ledger, = json.loads(old_purchase.payload)["charge_ledger_ids"]
        quote = payload(api.post(SUBSCRIPTIONS + "/quote", headers=owner,
                                 json={"action": "delete", "subscription_id": original_id}))
        deletion = {"consent_token": quote["consent_token"]}
        payload(panel.post(f"/_lab/drop-delete-reply/{original['v2_user_id']}"))
        pending_response = payload(api.post(original_path + "/delete", headers=owner, json=deletion), 503)
        assert pending_response["code"] == "operation_status"
        pending = journal(engine, original["username"])["delete"]
        assert pending.status == "pending" and pending.subscription_id == original_id
        assert pending.id in timeline(api, "partner", owner, original_id)

    # Real API startup reconciles the old, ambiguous delete using its stored target.
    with start_api(tmp_path, env) as api:
        payload(api.get(original_path, headers=owner), 404)
        recovered = journal(engine, original["username"])
        assert recovered["delete"].id == pending.id and recovered["delete"].status == "completed"
        assert set(recovered) == {"create", "increase", "delete"}
        for operation in recovered.values():
            assert operation.subscription_id is None
            assert json.loads(operation.payload)["subscription_id"] == original_id
        old_ids = {operation.id for operation in recovered.values()}
        assert timeline(api, "admin", admin, original_id) == {}

        replacement = create(api, owner, product_id, "timeline_same_owner")
        replacement_id = replacement["id"]
        assert (replacement_id == original_id) == reuses_id
        current = timeline(api, "partner", owner, replacement_id)
        assert {entry["username"] for entry in current.values()} == {replacement["username"]}
        assert set(current).isdisjoint(old_ids)
        assert timeline(api, "admin", admin, replacement_id) == current
        assert timeline(api, "partner", other, replacement_id) == {}

        payload(confirmed(api, owner, f"{SUBSCRIPTIONS}/{replacement_id}/delete", "delete",
                          sub_id=replacement_id))
        replacement_ops = journal(engine, replacement["username"])
        foreign = create(api, other, product_id, "timeline_other_owner")
        foreign_id = foreign["id"]
        assert (foreign_id == original_id) == reuses_id
        assert (foreign_id == replacement_id) == reuses_id
        current = timeline(api, "partner", other, foreign_id)
        assert {entry["username"] for entry in current.values()} == {foreign["username"]}
        assert set(current).isdisjoint(old_ids | {operation.id for operation in replacement_ops.values()})
        assert timeline(api, "partner", owner, foreign_id) == {}
        assert timeline(api, "admin", admin, foreign_id) == current
        assert old_ids <= set(timeline(api, "partner", owner))
        assert old_ids <= set(timeline(api, "admin", admin))
        assert set(timeline(api, "partner", other)).isdisjoint(old_ids)

        historical = payload(api.get(f"/api/partner/finance/receipts/operation/{old_purchase.id}", headers=owner))
        assert historical["subscription_id"] is None and historical["username"] == original["username"]
        assert Decimal(historical["charge"]["toman"]) > 0
        ledger_receipt = payload(api.get(f"/api/partner/finance/receipts/ledger/{purchase_ledger}", headers=owner))
        assert ledger_receipt["id"] == old_purchase.id and ledger_receipt["ledger_entry"]["id"] == purchase_ledger
        payload(api.get(f"/api/partner/finance/receipts/operation/{old_purchase.id}", headers=other), 404)
        historical_delete = payload(api.get(f"/api/admin/operations/{pending.id}", headers=admin))
        assert historical_delete["status"] == "completed" and historical_delete["subscription_id"] is None
        assert historical_delete["refund_state"] == "credited"

        # Replay of the already recovered intent is read-only, including after reuse.
        original_remote = original["v2_user_id"]
        proof = payload(panel.get("/_lab/delete-evidence"))
        assert proof["delete_ids"].count(original_remote) == 1
        ledger_before = payload(api.get("/api/partner/finance/ledger", headers=owner))
        replay = payload(api.post(original_path + "/delete", headers=owner, json=deletion))
        assert Decimal(replay["gb_refund"]) == Decimal(quote["gb_refund"])
        assert replay["days_refund"] == quote["days_refund"]
        assert payload(panel.get("/_lab/delete-evidence")) == proof
        assert payload(api.get("/api/partner/finance/ledger", headers=owner)) == ledger_before
        with Session(engine) as db:
            assert db.get(Subscription, foreign_id).username == foreign["username"]
            assert db.get(WalletLedger, purchase_ledger).subscription_id is None
        print(f"{engine.dialect.name}: original/subsequent/other IDs "
              f"{original_id}/{replacement_id}/{foreign_id}; history, ownership and recovery verified")


def test_sqlite_live_timeline_after_natural_id_reuse(tmp_path, deletion_panel):
    env = api_env(tmp_path, deletion_panel[0])
    engine = make_engine(env["DATABASE_URL"])
    try:
        run_subscription_timeline_lifecycle(tmp_path, deletion_panel, env, engine, reuses_id=True)
    finally:
        engine.dispose()
