"""Policy acceptance for the next development stage, on isolated data only."""
from contextlib import contextmanager
from decimal import Decimal

import pytest
from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.api import admin, partner as partner_api
from app.core.database import Base, make_engine
from app.core.errors import AppError
from app.models import AdminUser, Panel, Partner, PartnerProductCredit, PartnerProductPolicy, Product, Subscription
from app.schemas.dto import OrderPresetIn, OrderPresetUpdate, PartnerUpdate, ProductPartnerUpdate, ProductUpdate
from app.services.billing import gb_to_bytes
from app.services.product_edit import update_product_fields
from app.services.product_policy import ensure_operation, resolve_policy, validate_limits, validate_remaining


@pytest.fixture()
def db(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'policy.db'}", sqlite_write=True)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False, expire_on_commit=False) as session:
        panel = Panel(name="fixture", base_url="https://fixture.test", secure_path="fixture", admin_email="x@fixture.test", admin_password_enc="fixture")
        session.add(panel)
        session.flush()
        product = Product(panel_id=panel.id, plan_id=1, name="fixture A", email_domain="old.fixture.test", price_per_gb=100, price_per_day=5, active=True)
        other = Product(panel_id=panel.id, plan_id=2, name="fixture B", email_domain="old.fixture.test", price_per_gb=90, price_per_day=4, active=True)
        owner = Partner(username="fixture_owner", password_hash="fixture", balance_toman=5000, banned=False)
        second = Partner(username="fixture_second", password_hash="fixture", balance_toman=0, banned=False)
        session.add_all([product, other, owner, second])
        session.commit()
        yield session, product, other, owner, second
    engine.dispose()


def _sub(session, product, owner, username, *, domain=None, plan=None, remote_id=10):
    row = Subscription(partner_id=owner.id, product_id=product.id, username=username, v2_user_id=remote_id,
                       email_domain=domain, plan_id=plan, traffic_cap_gb=Decimal(10), expired_at=2000000000)
    session.add(row)
    session.commit()
    return row


def test_scoped_product_updates_conflict_and_do_not_bump_terms_for_label(db):
    session, product, _, _, _ = db
    original_version = product.version
    terms = product.policy_version
    response = admin.update_product(product.id, ProductUpdate(version=original_version, name="new label"), session)
    assert response["product"]["name"] == "new label"
    assert product.policy_version == terms
    response = admin.update_product(product.id, ProductUpdate(version=product.version, price_per_gb=150), session)
    new_version = response["product"]["version"]
    assert product.policy_version == terms + 1
    with pytest.raises(AppError) as caught:
        admin.update_product(product.id, ProductUpdate(version=original_version, active=False), session)
    assert caught.value.status_code == 409
    session.rollback()
    response = admin.update_product(product.id, ProductUpdate(version=new_version, active=False), session)
    assert response["product"]["price_per_gb"] == 150
    assert response["product"]["name"] == "new label"
    assert response["product"]["active"] is False
    with pytest.raises(ValidationError):
        ProductUpdate(active=True)
    with pytest.raises(ValidationError):
        ProductUpdate(version=product.version, active=None)


def test_shared_relation_zero_rates_inheritance_and_archive_preserves_assets(db):
    session, product, other, owner, second = db
    admin.update_product(product.id, ProductUpdate(version=product.version, purchase_access="selected"), session)
    initial = admin.product_partners(product.id, session)["items"]
    row = next(item for item in initial if item["partner_id"] == owner.id)
    assert row["effective_purchase_allowed"] is False and row["version"] == 0
    # Setting a tariff, even a zero tariff, never grants purchasing access.
    first = admin.update_product_partner(product.id, owner.id, ProductPartnerUpdate(version=0, price_per_gb=0), session)
    assert first["effective_price_per_gb"] == 0 and not first["effective_purchase_allowed"]
    second_edit = admin.update_partner_product(owner.id, product.id,
        ProductPartnerUpdate(version=first["version"], purchase_allowed=True), session, None)
    assert second_edit["effective_purchase_allowed"] is True and second_edit["price_per_gb"] == 0
    with pytest.raises(AppError) as conflict:
        admin.update_product_partner(product.id, owner.id, ProductPartnerUpdate(version=first["version"], price_per_day=7), session)
    assert conflict.value.status_code == 409
    session.rollback()
    credits = admin.get_partner(owner.id, session, AdminUser(id=1, username="fixture_viewer", password_hash="fixture"))["credits"]
    assert next(item for item in credits if item["id"] == product.id)["relation"] == second_edit
    policies = session.scalars(select(PartnerProductPolicy)).all()
    assert len(policies) == 1
    catalog = {item["id"]: item for item in partner_api._catalog(session, owner.id)}
    assert catalog[product.id]["price_per_gb"] == 0 and catalog[product.id]["can_create"]
    assert product.id not in {item["id"] for item in partner_api._catalog(session, second.id)}
    session.add(PartnerProductCredit(partner_id=owner.id, product_id=product.id, credit_gb=Decimal(4), credit_days=7))
    session.commit()
    admin.update_product_partner(product.id, owner.id, ProductPartnerUpdate(version=second_edit["version"], purchase_allowed=False), session)
    admin.update_product(product.id, ProductUpdate(version=product.version, archived=True), session)
    archived = next(item for item in partner_api._catalog(session, owner.id) if item["id"] == product.id)
    assert archived["archived"] and not archived["can_create"] and archived["credit_gb"] == "4" and archived["credit_days"] == 7
    assert archived["price_per_gb"] == 0
    admin.update_product(product.id, ProductUpdate(version=product.version, archived=False, active=True), session)
    current = resolve_policy(session, product, owner)
    assert not current.purchase_allowed
    assert current.price_per_gb == 0
    # Clear only the rate, not the purchase decision.
    updated = admin.update_product_partner(product.id, owner.id,
        ProductPartnerUpdate(version=current.relation.version, price_per_gb=None), session)
    assert updated["effective_price_per_gb"] == product.price_per_gb and not updated["effective_purchase_allowed"]


def test_exact_remaining_bounds_independent_dimensions_and_sales_suspension(db):
    session, product, _, owner, _ = db
    admin.update_product(product.id, ProductUpdate(version=product.version,
        min_order_gb=Decimal("10"), max_order_gb=Decimal("100"), max_order_days=31,
        allow_increase_days=False), session)
    policy = resolve_policy(session, product, owner)
    validate_remaining(policy, remaining_bytes=gb_to_bytes(100))
    with pytest.raises(AppError):
        validate_remaining(policy, remaining_bytes=gb_to_bytes(100)+1)
    with pytest.raises(AppError):
        validate_remaining(policy, remaining_bytes=gb_to_bytes(10)-1)
    # Exhausted cap: +20 after +10 overflow leaves exactly 10 GB, not 20.
    validate_remaining(policy, remaining_bytes=max(0, gb_to_bytes(120)-gb_to_bytes(110)))
    validate_remaining(policy, remaining_days=31)
    with pytest.raises(AppError):
        validate_remaining(policy, remaining_days=32)
    ensure_operation(policy, "increase", gb_changed=True)
    with pytest.raises(AppError):
        ensure_operation(policy, "increase", gb_changed=True, days_changed=True)
    admin.update_partner(owner.id, PartnerUpdate(version=owner.version, sales_suspended=True, admin_note="private fixture"), session, AdminUser(id=1, username="fixture_viewer", password_hash="fixture"))
    suspended = resolve_policy(session, product, owner)
    for action in ("create", "increase", "reset_traffic"):
        with pytest.raises(AppError):
            ensure_operation(suspended, action, gb_changed=True)
    for action in ("decrease", "delete", "reset_link"):
        ensure_operation(suspended, action, gb_changed=True)
    assert all("admin_note" not in item for item in partner_api._catalog(session, owner.id))
    assert admin.get_partner(owner.id, session, AdminUser(id=1, username="fixture_viewer", password_hash="fixture"))["admin_note"] == "private fixture"
    assert not suspended.can_create
    with pytest.raises(ValidationError):
        ProductUpdate(version=product.version, min_order_days=0)
    with pytest.raises(AppError):
        validate_limits(min_order_gb=Decimal(100), max_order_gb=Decimal(99))
    with pytest.raises(AppError):
        validate_limits(max_order_gb=Decimal("0.9"))


def test_order_presets_are_versioned_and_inactive_hidden(db):
    session, product, _, owner, _ = db
    first = admin.create_preset(product.id, OrderPresetIn(title="active", traffic_cap_gb=Decimal("4.5"), days=9, sort_order=5), session)
    second = admin.create_preset(product.id, OrderPresetIn(title="inactive", traffic_cap_gb=Decimal(4), days=5, active=False), session)
    item = next(i for i in partner_api._catalog(session, owner.id) if i["id"] == product.id)
    assert [preset["id"] for preset in item["presets"]] == [first["id"]]
    assert item["presets"][0]["traffic_cap_gb"] == "4.5"
    updated = admin.update_preset(product.id, first["id"], OrderPresetUpdate(version=first["version"], title="changed"), session)
    assert updated["title"] == "changed" and updated["days"] == 9
    with pytest.raises(AppError) as conflict:
        admin.delete_preset(product.id, first["id"], first["version"], session)
    assert conflict.value.status_code == 409
    session.rollback()
    assert admin.delete_preset(product.id, second["id"], second["version"], session) == {"ok": True}


def test_domain_identity_proof_and_independent_warnings(db):
    session, product, _, owner, _ = db
    old_complete = _sub(session, product, owner, "complete", domain="older.fixture.test", plan=3)
    old_missing = _sub(session, product, owner, "missing", remote_id=11)

    class Gateway:
        def fetch_by_id(self, remote_id):
            assert remote_id == old_missing.v2_user_id
            return {"id": remote_id, "email": "missing@old.fixture.test", "plan_id": 1}

        def get_plan(self, plan_id):
            raise AppError("fixture plan read unavailable", 502)

    @contextmanager
    def factory(_panel):
        yield Gateway()

    edited, warnings = update_product_fields(session, product.id, product.version, {"email_domain": "new.fixture.test"}, factory)
    session.commit()
    assert edited.email_domain == "new.fixture.test"
    assert old_complete.email_domain == "older.fixture.test" and old_complete.plan_id == 3
    assert old_missing.email_domain == "old.fixture.test" and old_missing.plan_id == 1
    assert any("دامنه اشتراک‌های قبلی" in warning for warning in warnings)
    assert "fixture plan read unavailable" in warnings


def test_domain_edit_blocks_unproved_legacy_identity(db):
    session, product, _, owner, _ = db
    old_missing = _sub(session, product, owner, "missing")

    class Gateway:
        def fetch_by_id(self, remote_id):
            return {"id": remote_id, "email": "missing@unproved.fixture.test", "plan_id": 1}

    @contextmanager
    def factory(_panel):
        yield Gateway()

    with pytest.raises(AppError) as blocked:
        update_product_fields(session, product.id, product.version, {"email_domain": "new.fixture.test"}, factory)
    assert blocked.value.status_code == 409
    session.rollback()
    assert old_missing.email_domain is None and old_missing.plan_id is None
    assert product.email_domain == "old.fixture.test"


def test_two_editors_really_serialize_against_same_sqlite_version(db):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    session, product, _, _, _ = db
    engine = session.get_bind()
    version, identifier = product.version, product.id
    # Release the fixture's read before concurrent service calls acquire the DB.
    session.commit()
    barrier = Barrier(2)

    def attempt(values):
        with Session(engine, expire_on_commit=False, autoflush=False) as editor:
            barrier.wait(timeout=10)
            try:
                response = admin.update_product(identifier, ProductUpdate(version=version, **values), editor)
                return 200, response["product"]
            except AppError as exc:
                editor.rollback()
                return exc.status_code, None

    with ThreadPoolExecutor(max_workers=2) as executor:
        status = executor.submit(attempt, {"active": False})
        price = executor.submit(attempt, {"price_per_gb": 777})
        outcomes = [status.result(timeout=20), price.result(timeout=20)]
    assert sorted(outcome[0] for outcome in outcomes) == [200, 409]
    winning = next(outcome[1] for outcome in outcomes if outcome[0] == 200)
    session.refresh(product)
    assert product.version == version + 1
    assert (product.active, product.price_per_gb) == (winning["active"], winning["price_per_gb"])


def test_product_policy_migration_keeps_real_old_rows(tmp_path, monkeypatch):
    from pathlib import Path
    from alembic import command
    from alembic.config import Config
    from app.core.config import settings
    from app.models import PanelOperation, WalletLedger

    path = (tmp_path / "previous.sqlite").resolve()
    monkeypatch.setattr(settings, "database_url", f"sqlite:///{path.as_posix()}")
    backend = Path(__file__).resolve().parents[3] / "backend"
    cfg = Config(str(backend / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend / "alembic"))
    command.upgrade(cfg, "0005_security_state")
    engine = make_engine(settings.database_url)
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO panels(id,name,base_url,secure_path,admin_email,admin_password_enc,status,created_at,updated_at) VALUES(1,'fixture','https://fixture.test','fixture','x@fixture.test','fixture','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
        conn.execute(text("INSERT INTO partners(id,username,password_hash,balance_toman,banned,created_at,updated_at) VALUES(1,'fixture','fixture',1234,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
        conn.execute(text("INSERT INTO products(id,panel_id,plan_id,name,email_domain,price_per_gb,price_per_day,active,created_at,updated_at) VALUES(1,1,7,'old active','old.fixture.test',12,34,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),(2,1,8,'old inactive','old.fixture.test',99,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
        conn.execute(text("INSERT INTO partner_product_credits(id,partner_id,product_id,credit_gb,credit_days) VALUES(1,1,1,8.125,3),(2,1,2,0,0)"))
        conn.execute(text("INSERT INTO subscriptions(id,partner_id,product_id,username,v2_user_id,traffic_cap_gb,expired_at,banned,blocked_by_partner_ban,created_at,updated_at,email_domain,plan_id) VALUES(1,1,1,'fixed',11,10,2000000000,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'fixed.fixture.test',9),(2,1,1,'incomplete',12,5,2000000001,1,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,NULL)"))
        conn.execute(text("INSERT INTO wallet_ledgers(id,partner_id,asset,amount,product_id,reason,actor_type,created_at) VALUES(1,1,'toman',1234,NULL,'admin_adjust','admin',CURRENT_TIMESTAMP)"))
        conn.execute(text("INSERT INTO panel_operations(id,partner_id,product_id,username,kind,status,payload,created_at,updated_at) VALUES(1,1,1,'pending','create','attention','{}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
    engine.dispose()
    command.upgrade(cfg, "0006_product_policy")
    command.upgrade(cfg, "0006_product_policy")
    engine = make_engine(settings.database_url)
    with Session(engine) as session:
        owner = session.get(Partner, 1)
        assert owner.banned and owner.balance_toman == 1234 and not owner.sales_suspended
        for product in session.scalars(select(Product)).all():
            assert not product.archived and product.purchase_access == "all"
            assert product.version == 1 and product.policy_version == 1
            assert product.min_order_gb is None and product.max_order_gb is None
            assert all(value for key, value in resolve_policy(session, product, owner).snapshot().items() if key.startswith("allow_"))
        assert session.get(Product, 1).active and not session.get(Product, 2).active
        assert session.get(PartnerProductCredit, 1).credit_gb == Decimal("8.125000")
        assert session.get(PartnerProductCredit, 2).credit_gb == Decimal(0)
        assert session.get(Subscription, 1).email_domain == "fixed.fixture.test" and session.get(Subscription, 1).plan_id == 9
        assert session.get(Subscription, 2).email_domain is None and session.get(Subscription, 2).plan_id is None
        assert session.get(WalletLedger, 1).amount == 1234 and session.get(WalletLedger, 1).consent_ref is None
        assert session.get(PanelOperation, 1).status == "attention" and session.get(PanelOperation, 1).payload == "{}"
        assert not session.scalars(select(PartnerProductPolicy)).all()
    engine.dispose()


def test_real_api_roles_and_effective_catalog_follow_admin_updates(db, monkeypatch):
    from datetime import timedelta
    from fastapi.testclient import TestClient
    from app.core.deps import get_db
    from app.core.security import hash_password
    from app.core.config import settings
    from app.core.timeutil import format_jalali_date, now_tehran
    from app.main import app
    from app.models import AdminUser

    session, product, _, owner, second = db
    password = "isolated-policy-fixture-2026"
    monkeypatch.setattr(settings, "secret_key", "isolated-policy-fixture-signing-key-2026")
    owner.password_hash = hash_password(password)
    second.password_hash = owner.password_hash
    session.add(AdminUser(username="fixture_admin", password_hash=owner.password_hash))
    session.commit()
    engine = session.get_bind()
    product_id, owner_id, owner_username, second_username = product.id, owner.id, owner.username, second.username
    session.commit()

    def dependency():
        with Session(engine, autoflush=False, expire_on_commit=False) as request_db:
            try:
                yield request_db
                request_db.commit()
            except Exception:
                request_db.rollback()
                raise

    app.dependency_overrides[get_db] = dependency
    client = TestClient(app)  # no production lifespan, isolated DB override only

    def headers(role, username):
        reply = client.post(f"/api/{role}/auth/login", json={"username": username, "password": password})
        assert reply.status_code == 200, reply.text
        return {"Authorization": "Bearer " + reply.json()["access_token"]}

    try:
        admin_headers = headers("admin", "fixture_admin")
        owner_headers = headers("partner", owner_username)
        second_headers = headers("partner", second_username)
        path = f"/api/admin/products/{product_id}"
        current = client.get(path, headers=admin_headers).json()
        reply = client.patch(path, headers=admin_headers, json={"version": current["version"], "purchase_access": "selected"})
        assert reply.status_code == 200, reply.text
        assert client.patch(path, headers=admin_headers, json={"version": current["version"], "active": False}).status_code == 409
        assert client.patch(path, headers=owner_headers, json={"version": reply.json()["product"]["version"], "active": True}).status_code == 401
        assert product_id not in {row["id"] for row in client.get("/api/partner/products", headers=owner_headers).json()["items"]}
        relation_path = f"{path}/partners/{owner_id}"
        rate = client.patch(relation_path, headers=admin_headers, json={"version": 0, "price_per_gb": 0})
        assert rate.status_code == 200 and not rate.json()["effective_purchase_allowed"]
        access = client.patch(f"/api/admin/partners/{owner_id}/products/{product_id}", headers=admin_headers,
                              json={"version": rate.json()["version"], "purchase_allowed": True})
        assert access.status_code == 200
        items = client.get("/api/partner/products", headers=owner_headers).json()["items"]
        effective = next(row for row in items if row["id"] == product_id)
        assert effective["price_per_gb"] == 0 and effective["can_create"]
        assert product_id not in {row["id"] for row in client.get("/api/partner/products", headers=second_headers).json()["items"]}
        profile_path = f"/api/admin/partners/{owner_id}"
        profile = client.get(profile_path, headers=admin_headers).json()
        suspend = client.patch(profile_path, headers=admin_headers, json={"version": profile["version"], "sales_suspended": True, "admin_note": "private fixture note"})
        assert suspend.status_code == 200
        assert "admin_note" not in client.get("/api/partner/me", headers=owner_headers).json()
        denied = client.post("/api/partner/subscriptions/quote", headers=owner_headers, json={
            "action": "create", "product_id": product_id, "username": "new_fixture_user",
            "traffic_cap_gb": "1", "end_date": format_jalali_date(now_tehran().date() + timedelta(days=5)),
        })
        assert denied.status_code == 403, denied.text
        # The failed purchase quote changes neither credit nor wallet.
        assert client.get("/api/partner/me", headers=owner_headers).json()["balance_toman"] == 5000
    finally:
        client.close()
        app.dependency_overrides.pop(get_db, None)
