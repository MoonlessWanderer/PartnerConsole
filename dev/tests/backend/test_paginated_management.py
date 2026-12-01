from decimal import Decimal

from sqlalchemy import insert, select

from app.models import PanelOperation, Partner, Product, Subscription
from test_security import bearer, security_api


def test_paginated_partner_lists_filter_and_project_only_needed_fields(security_api):
    client, sessions, ids = security_api
    headers = bearer("admin", ids["admin"])
    with sessions() as db:
        product_id = db.get(Subscription, ids["own"]).product_id
        db.execute(insert(Partner), [
            {"username": f"directory_{number:03d}", "display_name": f"همکار {number:03d}",
             "password_hash": "unused", "admin_note": "private",
             "banned": number % 3 == 0, "sales_suspended": number % 3 != 1}
            for number in range(1, 44)
        ])
        db.commit()
    for path, reverse in [("/api/admin/partners", True), (f"/api/admin/products/{product_id}/partners", False)]:
        pages = []
        for offset in (0, 20, 40):
            response = client.get(path, params={"q": "directory_", "limit": 20, "offset": offset}, headers=headers)
            assert response.status_code == 200, response.text
            data = response.json()
            assert data["total"] == 43 and data["limit"] == 20 and data["offset"] == offset
            assert len(data["items"]) == min(20, 43 - offset)
            assert all("admin_note" not in row and "password_hash" not in row for row in data["items"])
            pages.extend(row["username"] for row in data["items"])
        assert pages == sorted(pages, reverse=reverse) and len(set(pages)) == 43
        for status, expected in [("active", 15), ("paused", 14), ("banned", 14)]:
            filtered = client.get(path, params={"q": "directory_", "status": status}, headers=headers).json()
            assert filtered["total"] == expected == len(filtered["items"])
        match = client.get(path, params={"q": "همکار 026"}, headers=headers).json()
        assert [item["username"] for item in match["items"]] == ["directory_026"]
        empty = client.get(path, params={"q": "directory%"}, headers=headers).json()
        assert empty["total"] == 0 and empty["items"] == []
        for invalid in ({"limit": 101}, {"limit": 0}, {"offset": -1}, {"status": "invalid"}):
            assert client.get(path, params=invalid, headers=headers).status_code == 422


def test_reports_page_groups_without_changing_totals_and_scope_options(security_api):
    client, sessions, ids = security_api
    headers = bearer("admin", ids["admin"])
    partner_headers = bearer("partner", ids["partner"])
    with sessions() as db:
        product = db.get(Subscription, ids["own"]).product
        db.execute(insert(Partner), [
            {"username": f"breakdown_{number:03d}", "display_name": f"گروه {number:03d}", "password_hash": "unused"}
            for number in range(1, 44)
        ])
        db.flush()
        owners = list(db.scalars(select(Partner).where(Partner.username.like("breakdown%")).order_by(Partner.id)))
        first, last = owners[0], owners[-1]
        db.execute(insert(PanelOperation), [
            {"partner_id": owner.id, "product_id": product.id, "username": "fixture", "kind": "create", "status": "completed",
             "payload": '{"charge":{"toman":90,"gb_from_credit":"2.5","days_from_credit":3}}'}
            for owner in owners
        ])
        other_product = Product(panel_id=product.panel_id, plan_id=product.plan_id + 1, name="Exclusive other",
                                email_domain="other.test", price_per_gb=1, price_per_day=1)
        db.add(other_product)
        db.flush()
        db.get(Subscription, ids["foreign"]).product_id = other_product.id
        other_product_id = other_product.id
        known_id = last.id
        first_id = first.id
        db.commit()
    seen = []
    aggregate = {}
    for offset in (0, 20, 40, 60):
        response = client.get("/api/admin/reports", params={"partner_limit": 20, "partner_offset": offset, "limit": 2}, headers=headers)
        assert response.status_code == 200, response.text
        page = response.json()
        assert len(page["items"]) == 2 and page["total"] == 43
        assert page["partner_total"] == 43 and page["product_total"] == 1
        assert len(page["partners"]) == max(0, min(20, 43 - offset))
        expected = {"orders": 43, "toman": 3870, "credit_gb": Decimal("107.5"), "credit_days": 129,
                    "refund_gb": 0, "refund_days": 0, "missing_details": 0}
        assert {key: Decimal(value) for key, value in page["metrics"].items()} == expected
        for item in page["partners"]:
            seen.append(item["id"])
            for key in expected:
                aggregate[key] = aggregate.get(key, 0) + Decimal(item[key])
    assert seen == list(range(first_id, known_id + 1)) and aggregate == expected
    match = client.get("/api/admin/reports", params={"partner_q": "گروه 043", "product_q": "absent"}, headers=headers).json()
    assert [item["id"] for item in match["partners"]] == [known_id]
    assert match["partner_total"] == 1 and match["product_total"] == 0 and match["metrics"]["orders"] == 43
    assert client.get("/api/admin/reports", params={"partner_limit": 101}, headers=headers).status_code == 422

    options_url = "/api/admin/finance/options"
    response = client.get(options_url, params={"kind": "partner", "q": "breakdown_", "limit": 20, "selected_id": known_id}, headers=headers)
    assert response.status_code == 200, response.text
    options = response.json()
    assert options["total"] == 43 and len(options["items"]) == 20
    assert options["selected"] == {"id": known_id, "name": "breakdown_043"}
    assert all(item["id"] != known_id for item in options["items"])
    assert client.get(options_url, params={"kind": "partner", "q": "گروه 043"}, headers=headers).json()["items"] == [options["selected"]]
    partner_url = "/api/partner/finance/options"
    forbidden = client.get(partner_url, params={"kind": "partner", "selected_id": known_id}, headers=partner_headers).json()
    assert forbidden == {"items": [], "total": 0, "selected": None}
    own_options = client.get(partner_url, params={"kind": "product", "selected_id": other_product_id}, headers=partner_headers).json()
    assert own_options["total"] == 1 and own_options["selected"] is None
    assert all(item["id"] != other_product_id for item in own_options["items"])
