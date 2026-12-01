"""Persistent account feature acceptance using isolated, synthetic users and SQLite."""
import time

import pytest
from sqlalchemy import select

from app.core.security import create_token, decode_token
from app.models import AccountSession, LoginEvent
from test_security import PASSWORD, security_api


def login(client, role, username, *, password=PASSWORD, agent="Mozilla/5.0 (Windows NT 10.0) Chrome/120.0.0.0"):
    response = client.post(f"/api/{role}/auth/login", json={"username": username, "password": password},
                           headers={"User-Agent": agent})
    assert response.status_code == 200, response.json().get("detail")
    token = response.json()["access_token"]
    return {"Authorization": "Bearer " + token}, decode_token(token, role)["jti"]


def security(client, role, headers):
    response = client.get(f"/api/{role}/account/security", headers=headers)
    assert response.status_code == 200
    return response.json()


@pytest.mark.parametrize("role,username", [("partner", "shop1"), ("admin", "admin")])
def test_own_other_session_revocation_retains_current(security_api, role, username):
    client, sessions, ids = security_api
    first, first_id = login(client, role, username)
    second, second_id = login(client, role, username, agent="test browser")
    before = security(client, role, first)
    assert {row["id"] for row in before["sessions"]} == {first_id, second_id}
    assert [row["id"] for row in before["sessions"] if row["is_current"]] == [first_id]
    assert len(before["login_events"]) == 2
    assert next(row for row in before["sessions"] if row["id"] == first_id)["browser"] == "Chrome"
    assert next(row for row in before["sessions"] if row["id"] == second_id)["device"] == "unknown"
    response = client.post(f"/api/{role}/account/sessions/revoke", headers=first, json={"scope": "others"})
    assert response.status_code == 200 and response.json() == {"ok": True, "revoked": 1, "reauthenticate": False}
    assert client.get(f"/api/{role}/me", headers=first).status_code == 200
    assert client.get(f"/api/{role}/me", headers=second).status_code == 401
    assert next(row for row in security(client, role, first)["sessions"] if row["id"] == second_id)["status"] == "revoked"
    with sessions() as db:
        assert db.get(AccountSession, second_id).revoked_at is not None
    result = client.post(f"/api/{role}/account/sessions/revoke", headers=first,
                         json={"scope": "one", "session_id": first_id})
    assert result.status_code == 200 and result.json()["reauthenticate"] is True
    assert client.get(f"/api/{role}/me", headers=first).status_code == 401


@pytest.mark.parametrize("role,username", [("partner", "shop1"), ("admin", "admin")])
def test_own_password_change_requires_current_password_and_revokes_all(security_api, role, username):
    client, _, _ids = security_api
    first, _ = login(client, role, username)
    second, _ = login(client, role, username)
    update = f"/api/{role}/account/password"
    new = "New-synthetic-password-217!"
    failed = client.post(update, headers=first, json={"current_password": "wrong", "new_password": new})
    assert failed.status_code == 400
    assert client.get(f"/api/{role}/me", headers=second).status_code == 200
    changed = client.post(update, headers=first, json={"current_password": PASSWORD, "new_password": new})
    assert changed.status_code == 200 and changed.json()["revoked"] == 2 and changed.json()["reauthenticate"]
    for headers in (first, second):
        assert client.get(f"/api/{role}/me", headers=headers).status_code == 401
    current, _ = login(client, role, username, password=new)
    assert client.get(f"/api/{role}/me", headers=current).status_code == 200


def test_admin_managed_sessions_and_password_are_scoped_to_selected_partner(security_api):
    client, _, ids = security_api
    admin, _ = login(client, "admin", "admin")
    first, first_id = login(client, "partner", "shop1")
    second, _ = login(client, "partner", "shop1")
    other, _ = login(client, "partner", "other_shop")
    root = f"/api/admin/partners/{ids['partner']}/security"
    view = client.get(root, headers=admin)
    assert view.status_code == 200
    assert len(view.json()["sessions"]) == 2 and not any(row["is_current"] for row in view.json()["sessions"])
    assert client.post(root + "/sessions/revoke", headers=admin, json={"scope": "one", "session_id": first_id}).json()["revoked"] == 1
    assert client.get("/api/partner/me", headers=first).status_code == 401
    assert client.get("/api/partner/me", headers=second).status_code == 200
    new = "Synthetic-new-partner-password-316!"
    reset = client.post(root + "/password", headers=admin, json={"new_password": new})
    assert reset.status_code == 200 and reset.json()["revoked"] == 1
    assert client.get("/api/partner/me", headers=second).status_code == 401
    assert client.get("/api/admin/me", headers=admin).status_code == 200
    assert client.get("/api/partner/me", headers=other).status_code == 200
    final, _ = login(client, "partner", "shop1", password=new)
    all_revoked = client.post(root + "/sessions/revoke", headers=admin, json={"scope": "all"})
    assert all_revoked.status_code == 200 and all_revoked.json()["revoked"] == 1
    assert client.get("/api/partner/me", headers=final).status_code == 401


def test_login_history_records_real_attempts_and_no_fabricated_legacy_session(security_api):
    client, sessions, ids = security_api
    response = client.post("/api/partner/auth/login", json={"username": "shop1", "password": "wrong"})
    assert response.status_code == 401
    headers, _ = login(client, "partner", "shop1")
    data = security(client, "partner", headers)
    assert {row["result"] for row in data["login_events"]} == {"success", "invalid_credentials"}
    with sessions() as db:
        assert db.scalar(select(LoginEvent).where(LoginEvent.result == "invalid_credentials")).user_id == ids["partner"]
    # A signed but unregistered token represents the previous-version format;
    # it must require re-login, not create a fictional device/history entry.
    legacy = create_token("partner", ids["partner"], "shop1")
    assert client.get("/api/partner/me", headers={"Authorization": "Bearer " + legacy}).status_code == 401
    assert len(security(client, "partner", headers)["sessions"]) == 1


def test_last_activity_only_updates_after_interval(security_api):
    client, sessions, _ids = security_api
    headers, session_id = login(client, "partner", "shop1")
    with sessions() as db:
        created = db.get(AccountSession, session_id).last_active_at
    assert client.get("/api/partner/me", headers=headers).status_code == 200
    with sessions() as db:
        row = db.get(AccountSession, session_id)
        assert row.last_active_at == created
        row.last_active_at = int(time.time()) - 301
        db.commit()
    assert client.get("/api/partner/me", headers=headers).status_code == 200
    with sessions() as db:
        assert db.get(AccountSession, session_id).last_active_at >= created
