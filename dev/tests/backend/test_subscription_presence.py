"""An unavailable presence source cannot make unrelated subscription facts false."""
import pytest

from app.api import admin, partner
from app.core.errors import AppError
from app.integrations.v2board import V2BoardClient
from test_security import bearer, security_api


UNSUPPORTED = {
    "status": "unsupported", "source": None, "source_observed_at": None,
    "collected_at": None, "coverage": "unavailable",
}


def test_unsupported_presence_preserves_authentication_counts_and_subscription_state(security_api, monkeypatch):
    client, _, ids = security_api

    def deny_outbound(*args, **kwargs):
        pytest.fail("Listing and summaries must not contact V2Board")

    monkeypatch.setattr(V2BoardClient, "_send", deny_outbound)
    monkeypatch.setattr(admin, "client_for_panel", deny_outbound)
    monkeypatch.setattr(partner, "client_for_panel", deny_outbound)
    for role, owner, expected_one in (
        ("partner", ids["partner"], ids["own"]),
        ("partner", ids["other"], ids["foreign"]),
        ("admin", ids["admin"], ids["foreign"]),
    ):
        prefix = f"/api/{role}"
        headers = bearer(role, owner)
        path = prefix + "/subscriptions"
        parameters = {"limit": 1, "status": "active"}
        first = client.get(path, params=parameters, headers=headers)
        assert first.status_code == 200
        assert first.headers["cache-control"] == "no-store"
        data = first.json()
        assert data["total"] == (2 if role == "admin" else 1)
        assert data["presence"] == UNSUPPORTED
        assert [item["id"] for item in data["items"]] == [expected_one]
        assert data["items"][0]["presence"] == UNSUPPORTED
        assert data["items"][0]["status"] == "active"

        after = client.get(path, params={**parameters, "offset": 1}, headers=headers).json()
        assert [item["id"] for item in after["items"]] == ([ids["own"]] if role == "admin" else [])
        assert after["total"] == data["total"]
        filters = {**parameters, "offset": 300, "q": "unmatched", "presence": "online", "partner_id": ids["other"]}
        unavailable = client.get(path, params=filters, headers=headers)
        assert unavailable.status_code == 200
        assert unavailable.headers["cache-control"] == "no-store"
        assert unavailable.json() == {"items": [], "total": None, "presence": UNSUPPORTED}
        assert client.get(path, params=filters).status_code == 401
        assert client.get(path, params={**filters, "presence": "invalid"}, headers=headers).status_code == 422

        for summary_route in ("/home-summary", "/dashboard"):
            response = client.get(prefix + summary_route, headers=headers)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            assert response.json()["presence"] == {**UNSUPPORTED, "online_count": None}


def test_subscription_detail_keeps_usage_failure_separate_from_presence(security_api, monkeypatch):
    client, _, ids = security_api
    contact_count = 0

    def panel_offline(*args):
        nonlocal contact_count
        contact_count += 1
        raise AppError("پنل در دسترس نیست", 502)

    monkeypatch.setattr(partner, "client_for_panel", panel_offline)
    headers = bearer("partner", ids["partner"])
    foreign = client.get(f"/api/partner/subscriptions/{ids['foreign']}", headers=headers)
    assert foreign.status_code == 404
    assert contact_count == 0
    detail = client.get(f"/api/partner/subscriptions/{ids['own']}", headers=headers)
    assert detail.status_code == 200
    assert detail.headers["cache-control"] == "no-store"
    assert detail.json()["presence"] == UNSUPPORTED
    assert detail.json()["used_gb"] is None and detail.json()["live_error"]
    assert contact_count == 1


def test_presence_is_not_reused_after_logout(security_api):
    client, _, ids = security_api
    headers = bearer("partner", ids["partner"])
    path = "/api/partner/subscriptions?presence=online"
    assert client.get(path, headers=headers).json()["total"] is None
    assert client.post("/api/partner/auth/logout", headers=headers).status_code == 200
    assert client.get(path, headers=headers).status_code == 401
