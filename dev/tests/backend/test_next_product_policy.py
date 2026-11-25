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
from app.models import Panel, Partner, PartnerProductCredit, PartnerProductPolicy, Product, Subscription
from app.schemas.dto import OrderPresetIn, OrderPresetUpdate, PartnerUpdate, ProductPartnerUpdate, ProductUpdate
from app.services.billing import gb_to_bytes
from app.services.product_edit import update_product_fields
from app.services.product_policy import ensure_operation, resolve_policy, validate_limits, validate_remaining


@pytest.fixture()
def db(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'policy.db'}")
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
    credits = admin.get_partner(owner.id, session)["credits"]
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
    admin.update_partner(owner.id, PartnerUpdate(version=owner.version, sales_suspended=True, admin_note="private fixture"), session)
    suspended = resolve_policy(session, product, owner)
    for action in ("create", "increase", "reset_traffic"):
        with pytest.raises(AppError):
            ensure_operation(suspended, action, gb_changed=True)
    for action in ("decrease", "delete", "reset_link"):
        ensure_operation(suspended, action, gb_changed=True)
    assert all("admin_note" not in item for item in partner_api._catalog(session, owner.id))
    assert admin.get_partner(owner.id, session)["admin_note"] == "private fixture"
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
