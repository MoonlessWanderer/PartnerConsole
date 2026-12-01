"""Definitive history, report period, scoped finance reads and deduplicated notices."""
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal
import json

import pytest
from sqlalchemy import select

from app.core.timeutil import TZ, format_jalali_date, today_tehran
from app.models import PanelOperation, Subscription, Partner, Product, WalletLedger
from app.models.notification_state import NotificationRead
from test_security import security_api, bearer


def populate(sessions, ids):
    """Test-only durable journal fixtures, not product seed data."""
    today = today_tehran()
    start = datetime.combine(today, time.min, TZ).astimezone(timezone.utc)
    with sessions() as db:
        product = db.get(Subscription, ids["own"]).product
        product.price_per_gb = 998
        product.name = "Current product name"
        def operation(kind, status, data, *, owner=ids["partner"], moment=start, username="shop_sub"):
            item = PanelOperation(partner_id=owner, product_id=product.id, username=username, kind=kind, status=status,
                                  payload=json.dumps(data), created_at=moment, updated_at=moment)
            db.add(item)
            db.flush()
            return item
        debit = WalletLedger(partner_id=ids["partner"], product_id=product.id, asset="toman", amount=-90,
                             reason="create", actor_type="partner", actor_id=ids["partner"], created_at=start)
        db.add(debit)
        db.flush()
        first = operation("create", "completed", {"charge": {"toman":90,"gb_from_credit":"2.500000","days_from_credit":3},
                                                   "product_name":"Old product", "price_per_gb":12, "charge_ledger_ids":[debit.id],
                                                   "secret":"do not disclose", "actor_type":"partner", "actor_id":ids["partner"]})
        operation("increase", "completed", {"charge": {"toman":0,"gb_from_credit":"1.25","days_from_credit":0}})
        operation("reset_traffic", "completed", {"cost":5,"used_gb":"0.25"})
        operation("increase", "pending", {"charge": {"toman":999,"gb_from_credit":"99","days_from_credit":7}})
        operation("create", "failed", {"charge": {"toman":1111,"gb_from_credit":"4","days_from_credit":4}})
        operation("delete", "completed", {"gb_back":"1.75","days_back":6, "refund_deferred":True})
        operation("decrease", "attention", {"gb_back":"80","days_back":12, "refund_deferred":True})
        operation("create", "completed", {"charge": {"toman":100,"gb_from_credit":"1","days_from_credit":0}}, owner=ids["other"])
        operation("increase", "completed", {"charge": {"toman":777,"gb_from_credit":"0","days_from_credit":0}}, moment=start-timedelta(microseconds=1))
        operation("create", "completed", {"charge": {"toman":888,"gb_from_credit":"0","days_from_credit":0}}, moment=start+timedelta(days=1))
        legacy = WalletLedger(partner_id=ids["partner"], product_id=product.id, asset="gb", amount=-2,
                              reason="increase", actor_type="partner", actor_id=ids["partner"], created_at=start)
        db.add(legacy); db.flush()
        values = first.id, debit.id, legacy.id, product.id, format_jalali_date(today)
        db.commit()
        return values


def test_report_uses_definite_operations_and_tehran_registration_date(security_api):
    client, sessions, ids = security_api
    first, debit, legacy, product, day = populate(sessions, ids)
    query=f"?start={day}&end={day}"
    pr = client.get("/api/partner/reports"+query+f"&partner_id={ids['other']}", headers=bearer("partner",ids["partner"]))
    assert pr.status_code == 200, pr.text
    result=pr.json(); metrics=result["metrics"]
    assert metrics["orders"]==3 and Decimal(metrics["toman"])==95
    assert Decimal(metrics["credit_gb"])==Decimal("3.75") and Decimal(metrics["credit_days"])==3
    assert Decimal(metrics["refund_gb"])==Decimal("1.75") and Decimal(metrics["refund_days"])==6
    assert result["excluded_operations"]==3 and result["total"]==4
    assert result["partners"]==[] and result["partner_total"]==0
    assert len(result["products"])==1 and Decimal(result["products"][0]["toman"])==95
    ar=client.get("/api/admin/reports"+query, headers=bearer("admin",ids["admin"]))
    assert ar.status_code==200, ar.text
    assert Decimal(ar.json()["metrics"]["toman"])==195
    assert len(ar.json()["partners"])==2
    assert client.get("/api/admin/reports?start=1400/01/01&end=1402/01/01",headers=bearer("admin",ids["admin"])).status_code==400


def test_report_keeps_totals_when_group_pages_are_empty_and_payloads_are_incomplete(security_api):
    client, sessions, ids = security_api
    _, _, _, product_id, day = populate(sessions, ids)
    registered = datetime.combine(today_tehran(), time.min, TZ).astimezone(timezone.utc)
    with sessions() as db:
        db.add_all([
            PanelOperation(partner_id=ids["partner"], product_id=product_id, kind="increase",
                           status="completed", payload="invalid legacy JSON", created_at=registered),
            PanelOperation(partner_id=ids["partner"], product_id=product_id, kind="increase",
                           status="completed", payload='{"charge":{"toman":0,"gb_from_credit":"0.001","days_from_credit":0}}',
                           created_at=registered),
        ])
        db.commit()

    headers = bearer("admin", ids["admin"])
    params = {"start": day, "end": day}
    full = client.get("/api/admin/reports", headers=headers, params=params).json()
    assert full["total"] == 7
    assert full["metrics"]["orders"] == 6
    assert full["metrics"]["missing_details"] == 1
    assert Decimal(full["metrics"]["credit_gb"]) == Decimal("4.751")
    assert full["products"][0]["missing_details"] == 1

    after_last = client.get("/api/admin/reports", headers=headers,
                            params={**params, "product_offset": 1, "partner_offset": 2}).json()
    assert after_last["products"] == after_last["partners"] == []
    assert after_last["product_total"] == 1 and after_last["partner_total"] == 2
    no_matches = client.get("/api/admin/reports", headers=headers,
                            params={**params, "product_q": "missing", "partner_q": "missing"}).json()
    assert no_matches["products"] == no_matches["partners"] == []
    assert no_matches["product_total"] == no_matches["partner_total"] == 0
    for result in (after_last, no_matches):
        assert result["total"] == full["total"] and result["metrics"] == full["metrics"]


def test_receipts_only_use_explicit_ids_and_historical_snapshot(security_api):
    client,sessions,ids=security_api
    first,debit,legacy,product,day=populate(sessions,ids)
    headers=bearer("partner",ids["partner"])
    r=client.get(f"/api/partner/finance/receipts/ledger/{debit}",headers=headers)
    assert r.status_code==200, r.text
    receipt=r.json()
    assert receipt["source"]=="operation" and receipt["id"]==first
    assert receipt["product_name"]=="Old product" and Decimal(receipt["price_per_gb"])==12
    assert receipt["ledger_entry"]["id"]==debit and "secret" not in r.text
    assert client.get(f"/api/partner/finance/receipts/operation/{first}",headers=bearer("partner",ids["other"])).status_code==404
    old=client.get(f"/api/partner/finance/receipts/ledger/{legacy}",headers=headers).json()
    assert old["source"]=="ledger" and old["historical_details_unavailable"]
    ledger=client.get(f"/api/partner/finance/ledger?asset=gb&partner_id={ids['other']}",headers=headers).json()
    assert ledger["total"]==1 and ledger["items"][0]["id"]==legacy
    timeline=client.get("/api/partner/finance/timeline",headers=headers).json()["items"]
    assert any(row["id"]==first and row["source"]=="operation" for row in timeline)


def test_notification_read_is_persistent_idempotent_and_owner_scoped(security_api):
    client,sessions,ids=security_api
    first,_,_,_,_=populate(sessions,ids)
    headers=bearer("partner",ids["partner"])
    r=client.get("/api/partner/notifications",headers=headers)
    assert r.status_code==200, r.text
    before=r.json(); target=f"op:{first}:completed"
    assert len({item["id"] for item in before["items"]})==len(before["items"])
    assert any(item["id"]==target for item in before["items"])
    for _ in range(2):
        assert client.post(f"/api/partner/notifications/{target}/read",headers=headers).status_code==200
    after=client.get("/api/partner/notifications",headers=headers).json()
    assert after["unread"]==before["unread"]-1
    assert next(item for item in after["items"] if item["id"]==target)["read"] is True
    assert client.post(f"/api/partner/notifications/{target}/read",headers=bearer("partner",ids["other"])).status_code==404
    with sessions() as db:
        assert db.get(NotificationRead,("partner",ids["partner"],target)) is not None
    assert client.get("/api/admin/notifications",headers=bearer("admin",ids["admin"])).status_code==200


def test_summary_wallet_fingerprint_stable_and_current(security_api):
    client,sessions,ids=security_api
    headers=bearer("partner",ids["partner"])
    first=client.get("/api/partner/home-summary",headers=headers).json()
    second=client.get("/api/partner/home-summary",headers=headers).json()
    assert first["account_key"]==second["account_key"] and first["wallet_fingerprint"]==second["wallet_fingerprint"]
    assert first["subscription_count"]==1
    with sessions() as db:
        partner=db.get(Partner,ids["partner"])
        partner.balance_toman+=10
        db.commit()
    changed=client.get("/api/partner/home-summary",headers=headers).json()
    assert changed["account_key"]==first["account_key"] and changed["wallet_fingerprint"]!=first["wallet_fingerprint"]
    other=client.get("/api/partner/home-summary",headers=bearer("partner",ids["other"])).json()
    assert other["account_key"]!=first["account_key"]


def test_security_reset_generates_only_account_owner_notice(security_api):
    client,sessions,ids=security_api
    response=client.post(f"/api/admin/partners/{ids['partner']}/security/password", headers=bearer("admin",ids["admin"]), json={"new_password":"new-test-password-only-942"})
    assert response.status_code==200, response.text
    # Trusted fixture session persists a fresh test session after the reset.
    partner_headers=bearer("partner",ids["partner"])
    notices=client.get("/api/partner/notifications",headers=partner_headers).json()
    account_notice=next(item for item in notices["items"] if item["source"]=="account")
    assert account_notice["kind"]=="password_reset" and "password-only" not in str(account_notice)
    assert client.post(f"/api/partner/notifications/{account_notice['id']}/read",headers=partner_headers).status_code==200
    other=client.get("/api/partner/notifications",headers=bearer("partner",ids["other"])).json()
    assert not any(item["source"]=="account" for item in other["items"])
    admin=client.get("/api/admin/notifications",headers=bearer("admin",ids["admin"])).json()
    assert not any(item["source"]=="account" for item in admin["items"])


def test_admin_wallet_display_identity_bound_to_viewer_and_target(security_api):
    from app.models import AdminUser
    client,sessions,ids=security_api
    headers=bearer("admin",ids["admin"])
    target=f"/api/admin/partners/{ids['partner']}"
    a=client.get(target,headers=headers).json()
    again=client.get(target,headers=headers).json()
    assert a['account_key']==again['account_key'] and a['wallet_fingerprint']==again['wallet_fingerprint']
    other=client.get(f"/api/admin/partners/{ids['other']}",headers=headers).json()
    assert other['account_key']!=a['account_key'] and other['wallet_fingerprint']!=a['wallet_fingerprint']
    with sessions() as db:
        admin=db.get(AdminUser,ids['admin']);second=AdminUser(username='second_viewer',password_hash=admin.password_hash)
        db.add(second);db.flush();second_id=second.id
        partner=db.get(Partner,ids['partner']);partner.balance_toman+=5;db.commit()
    changed=client.get(target,headers=headers).json()
    assert changed['account_key']==a['account_key'] and changed['wallet_fingerprint']!=a['wallet_fingerprint']
    second=client.get(target,headers=bearer('admin',second_id)).json()
    own=client.get('/api/partner/home-summary',headers=bearer('partner',ids['partner'])).json()
    assert len({changed['account_key'],second['account_key'],own['account_key']})==3
    assert len({changed['wallet_fingerprint'],second['wallet_fingerprint'],own['wallet_fingerprint']})==3
