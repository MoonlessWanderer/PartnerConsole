"""Real HTTP evidence for F25 with the repository's isolated V2Board simulator."""

import httpx

from app.core.database import make_engine
from app.models import PanelOperation, Partner, PartnerProductCredit, Subscription, WalletLedger
from sqlalchemy import select
from sqlalchemy.orm import Session
from local_http import local_server
from test_stage6_http import api_env, confirmed, confirmed_adjust, create, payload, prepare
from v2lab.server import GB


def test_f25_reset_above_product_order_cap_uses_effective_rate(tmp_path):
    route = "/api/partner/subscriptions"
    max_order_gb = 15
    rate = 1777
    sent_up = GB + 1
    sent_down = 2 * GB + GB // 4
    expected = (sent_up + sent_down) * rate // GB

    with local_server(tmp_path, "financial_panel_lab:app") as (panel_url, _):
        env = api_env(tmp_path, panel_url)
        with (
            local_server(tmp_path, "app.main:app", env=env) as (api_url, _),
            httpx.Client(base_url=api_url, trust_env=False, timeout=10) as api,
            httpx.Client(base_url=panel_url, trust_env=False, timeout=10) as panel,
        ):
            admin, partner, partner_id, product_id = prepare(api, panel_url)
            product_path = f"/api/admin/products/{product_id}"
            product = payload(api.get(product_path, headers=admin))
            revised = payload(api.patch(product_path, headers=admin, json={
                "version": product["version"], "max_order_gb": max_order_gb, "allow_reset_traffic": True,
            }))["product"]
            assert float(revised["max_order_gb"]) == max_order_gb and revised["allow_reset_traffic"]
            assert payload(api.get(f"/api/admin/partners/{partner_id}", headers=admin))["sales_suspended"] is False
            policy = payload(api.patch(product_path + f"/partners/{partner_id}", headers=admin, json={
                "version": 0, "price_per_gb": rate,
            }))
            assert policy["effective_price_per_gb"] == rate != product["price_per_gb"]

            created = create(api, partner, product_id, "f25_reset_limit")
            sub_id, user_id = created["id"], created["v2_user_id"]
            sub_path = f"{route}/{sub_id}"
            traffic_path = f"/_lab/users/{user_id}/traffic"
            for used, cap in ((6, 15), (9, 22)):
                payload(panel.post(traffic_path, json={"u": used * GB, "d": 0}))
                updated = payload(confirmed(api, partner, sub_path + "/increase", "increase",
                                            {"traffic_cap_gb": cap}, sub_id))
                assert int(updated["traffic_cap_gb"]) == cap
            adjust_path = f"/api/admin/partners/{partner_id}/adjust"
            for asset, amount in (("gb", 3), ("days", 6)):
                payload(confirmed_adjust(api, adjust_path, headers=admin, json={
                    "product_id": product_id, "asset": asset, "amount": amount,
                }))

            engine = make_engine(env["DATABASE_URL"])
            def local_state():
                with Session(engine) as db:
                    sub = db.get(Subscription, sub_id)
                    wallet = db.get(Partner, partner_id).balance_toman
                    credits = db.scalar(select(PartnerProductCredit).where(
                        PartnerProductCredit.partner_id == partner_id,
                        PartnerProductCredit.product_id == product_id,
                    ))
                    ledgers = db.scalars(select(WalletLedger).where(
                        WalletLedger.partner_id == partner_id,
                    ).order_by(WalletLedger.id)).all()
                    operations = db.scalars(select(PanelOperation).where(
                        PanelOperation.partner_id == partner_id,
                    ).order_by(PanelOperation.id)).all()
                    return {
                        "wallet": wallet,
                        "credits": (credits.credit_gb, credits.credit_days),
                        "subscription": (sub.id, sub.traffic_cap_gb, sub.expired_at, sub.v2_user_id),
                        "ledger": [(row.id, row.asset, row.amount, row.reason,
                                    row.product_id, row.subscription_id) for row in ledgers],
                        "operations": [(row.id, row.kind, row.status,
                                        row.product_id, row.subscription_id) for row in operations],
                    }

            def upstream_state():
                user, = payload(panel.get("/_lab/users"))["data"]
                return {key: user[key] for key in ("id", "u", "d", "transfer_enable", "expired_at", "plan_id")}

            try:
                payload(panel.post(traffic_path, json={"u": sent_up, "d": sent_down}))
                before = local_state()
                upstream = upstream_state()
                assert before["credits"] == (3, 6)
                assert before["subscription"][1] == 22 > max_order_gb
                assert upstream["transfer_enable"] == 22 * GB and upstream["u"] + upstream["d"] == sent_up + sent_down
                assert before["wallet"] > expected
                assert payload(panel.get("/_lab/traffic-resets"))["requests"] == []
                preview = payload(api.post(route + "/quote", headers=partner, json={
                    "action": "reset_traffic", "subscription_id": sub_id,
                }))
                assert preview["affordable"] and preview["price_per_gb"] == rate and preview["toman"] == expected
                assert preview["gb_from_credit"] == "0" and preview["days_from_credit"] == 0
                assert preview["remaining_after_bytes"] is None
                assert local_state() == before and upstream_state() == upstream

                confirmation = {"consent_token": preview["consent_token"]}
                settled = payload(api.post(sub_path + "/reset-traffic", headers=partner, json=confirmation))
                after = local_state()
                assert settled["cost_toman"] == expected
                assert after["wallet"] == before["wallet"] - expected
                assert after["subscription"] == before["subscription"] and after["credits"] == before["credits"]
                assert after["ledger"][:-1] == before["ledger"]
                assert after["ledger"][-1][1:] == ("toman", -expected, "reset_traffic", product_id, sub_id)
                assert after["operations"][:-1] == before["operations"]
                assert after["operations"][-1][1:] == ("reset_traffic", "completed", product_id, sub_id)
                assert upstream_state() == {**upstream, "u": 0, "d": 0}
                assert payload(panel.get("/_lab/traffic-resets"))["requests"] == [{"id": user_id, "u": 0, "d": 0}]
                assert payload(api.post(sub_path + "/reset-traffic", headers=partner,
                                        json=confirmation))["cost_toman"] == expected
                assert local_state() == after and upstream_state() == {**upstream, "u": 0, "d": 0}
                assert len(payload(panel.get("/_lab/traffic-resets"))["requests"]) == 1
                print(f"F25 cap=22GB > max_order=15GB; raw_used={sent_up+sent_down} B; "
                      f"effective_rate={rate}; quote/debit={expected}; wallet={before['wallet']}->{after['wallet']}; "
                      f"credits={after['credits']}; journal={after['operations'][-1][0]}; "
                      f"ledger={after['ledger'][-1][0]}; remote u=d=0; replay unchanged.")
            finally:
                engine.dispose()
