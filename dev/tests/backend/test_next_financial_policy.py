"""P0 policy acceptance against the real financial services and panel simulator."""
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.core.errors import AppError
from app.core.timeutil import format_jalali_date, ts_to_tehran_date
from app.models import PanelOperation, PartnerProductPolicy, WalletLedger
from app.services.billing import gb_to_bytes
from app.services.subscriptions import (Actor, create_subscription, decrease_subscription,
                                        increase_subscription, quote_operation, reset_traffic)
from test_billing import NOW, db, gateway, seed, sim


def quote(db, partner, product, client, *, action='create', sub=None, cap=None, days=None):
    return quote_operation(db, partner_id=partner.id, action=action,
                           product_id=product.id if sub is None else None,
                           subscription_id=sub.id if sub else None, traffic_cap_gb=cap,
                           end_date=format_jalali_date(NOW.date() + timedelta(days=days)) if days else None,
                           gateway=client, now=NOW)


def create(db, partner, product, client, cap=100, days=20, username='policy_user'):
    return create_subscription(db, partner_id=partner.id, product_id=product.id, username=username,
                               traffic_cap_gb=cap, end_date=format_jalali_date(NOW.date()+timedelta(days=days)),
                               note=None, actor=Actor('partner', partner.id), gateway=client, now=NOW)


def increase(db, partner, sub, client, cap=None, days=None):
    return increase_subscription(db, sub_id=sub.id, partner_id=partner.id, traffic_cap_gb=cap,
                                 end_date=format_jalali_date(NOW.date()+timedelta(days=days)) if days else None,
                                 actor=Actor('partner', partner.id), gateway=client, now=NOW)


def test_create_limits_same_for_quote_and_commit(db, sim):
    partner, product = seed(db)
    product.min_order_gb, product.max_order_gb = Decimal('5'), Decimal('10')
    product.min_order_days, product.max_order_days = 3, 9
    db.commit()
    with gateway(sim) as client:
        for cap, days in ((4, 3), (Decimal('10.000001'), 9), (5, 2), (5, 10), (5, 3651)):
            with pytest.raises(AppError):
                quote(db, partner, product, client, cap=cap, days=days)
            with pytest.raises(AppError):
                create(db, partner, product, client, cap=cap, days=days)
            db.rollback()
        assert sim.generates == 0
        assert quote(db, partner, product, client, cap=5, days=3)['toman'] == 8000
        sub, charge, _ = create(db, partner, product, client, cap=10, days=9)
        assert sub.traffic_cap_gb == 10 and charge.toman == 19000
        assert sim.generates == 1
    assert db.scalar(select(func.count()).select_from(PanelOperation)) == 1


@pytest.mark.parametrize(('usage', 'cap', 'allowed', 'remaining'), [
    (80, 180, True, 100), (80, Decimal('180.000001'), False, None),
    (110, 120, True, 10), (98, 105, False, None), (80, 105, True, 25),
])
def test_renewal_uses_raw_remaining_bytes_not_added_volume(db, sim, usage, cap, allowed, remaining):
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        product.min_order_gb, product.max_order_gb = Decimal('10'), Decimal('100')
        db.commit()
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(usage)
        before = partner.balance_toman
        if allowed:
            preview = quote(db, partner, product, client, action='increase', sub=sub, cap=cap)
            assert preview['remaining_after_bytes'] == gb_to_bytes(remaining)
            updated, charge = increase(db, partner, sub, client, cap=cap)
            assert updated.traffic_cap_gb == cap
            assert charge.toman == preview['toman'] and partner.balance_toman == before-charge.toman
        else:
            with pytest.raises(AppError):
                quote(db, partner, product, client, action='increase', sub=sub, cap=cap)
            with pytest.raises(AppError):
                increase(db, partner, sub, client, cap=cap)
            db.rollback()
            assert db.get(type(partner), partner.id).balance_toman == before
            assert sim.users[sub.v2_user_id]['transfer_enable'] == gb_to_bytes(100)


def test_only_increased_axes_checked_and_combined_needs_both_permissions(db, sim):
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        product.max_order_days = 1
        product.max_order_gb = Decimal('1')
        db.commit()
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(100)
        # Time already outside the new limit; volume-only still works at exact boundary.
        preview = quote(db, partner, product, client, action='increase', sub=sub, cap=101)
        assert preview['remaining_after_days'] is None and preview['remaining_after_bytes'] == gb_to_bytes(1)
        increase(db, partner, sub, client, cap=101)
        product.max_order_days = 30
        product.allow_increase_gb = False
        db.commit()
        # Existing volume over new cap is irrelevant to time-only extension.
        preview = quote(db, partner, product, client, action='increase', sub=sub, days=22)
        assert preview['need_days'] == 2
        with pytest.raises(AppError):
            quote(db, partner, product, client, action='increase', sub=sub, cap=102, days=22)
        with pytest.raises(AppError):
            increase(db, partner, sub, client, cap=102, days=22)
        db.rollback()
        increase(db, partner, sub, client, days=22)
        assert ts_to_tehran_date(sub.expired_at) == NOW.date()+timedelta(days=22)


@pytest.mark.parametrize('bad_info', [{}, {'u': -1}, {'u': 0, 'd': None}, {'email': 'foreign@example.test'}])
def test_missing_or_foreign_usage_never_debits(db, sim, bad_info):
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        opening = partner.balance_toman
        class BadUsage:
            def __getattr__(self, name):
                return getattr(client, name)
            def get_user_info(self, user_id):
                info = dict(client.get_user_info(user_id))
                if not bad_info:
                    info.pop('u')
                return {**info, **bad_info}
        with pytest.raises(AppError):
            quote(db, partner, product, BadUsage(), action='increase', sub=sub, cap=120)
        with pytest.raises(AppError):
            increase(db, partner, sub, BadUsage(), cap=120)
        db.rollback()
        assert db.get(type(partner), partner.id).balance_toman == opening
        assert db.scalar(select(func.count()).select_from(PanelOperation)) == 1


def test_zero_override_purchase_access_and_sales_suspension_independent(db, sim):
    partner, product = seed(db, credit_gb=10, credit_days=10)
    relation = PartnerProductPolicy(partner_id=partner.id, product_id=product.id, price_per_gb=0)
    db.add(relation)
    db.commit()
    with gateway(sim) as client:
        preview = quote(db, partner, product, client, cap=100, days=20)
        assert (preview['price_per_gb'], preview['price_per_day'], preview['toman']) == (0, 1000, 10000)
        sub, charge, _ = create(db, partner, product, client)
        assert charge.toman == preview['toman']
        relation.purchase_allowed = False
        db.commit()
        with pytest.raises(AppError):
            quote(db, partner, product, client, cap=100, days=20)
        assert quote(db, partner, product, client, action='increase', sub=sub, cap=101)['toman'] == 0
        partner.sales_suspended = True
        db.commit()
        with pytest.raises(AppError):
            increase(db, partner, sub, client, cap=101)
        db.rollback()
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(2)
        with pytest.raises(AppError):
            quote(db, partner, product, client, action='reset_traffic', sub=sub)
        with pytest.raises(AppError):
            reset_traffic(db, sub_id=sub.id, partner_id=partner.id, actor=Actor('partner', partner.id), gateway=client)
        db.rollback()
        # Decrease is a non-purchase despite limits and suspension.
        product.min_order_gb = Decimal('100')
        db.commit()
        preview = quote(db, partner, product, client, action='decrease', sub=sub, cap=90)
        assert preview['gb_refund'] == '10'
        _, refunded, _ = decrease_subscription(db, sub_id=sub.id, partner_id=partner.id, traffic_cap_gb=90,
                                               end_date=None, actor=Actor('partner', partner.id), gateway=client, now=NOW)
        assert refunded == 10
        assert db.scalar(select(func.count()).select_from(WalletLedger).where(WalletLedger.reason=='decrease')) == 1


def _session(db, role, account):
    from app.core.security import create_account_session, decode_token
    token = create_account_session(db, role, account.id, account.username)
    db.commit()
    return decode_token(token, role)


def _approved_increase(db, partner, product, sub, client, session, cap):
    from app.services import consent
    preview = quote(db, partner, product, client, action='increase', sub=sub, cap=cap)
    params = consent.parameters(None, sub.id, Decimal(cap), None)
    proof = consent.issue(session, 'increase', params, product, sub, preview)
    return params, proof, preview


def test_change_in_usage_rechecks_request_without_increasing_price(db, sim):
    from app.services import consent
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        product.min_order_gb, product.max_order_gb = Decimal(10), Decimal(100)
        db.commit()
        client.financial_recovery_target = consent.recovery_target(product.panel)
        session = _session(db, 'partner', partner)
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(80)
        params, token, preview = _approved_increase(db, partner, product, sub, client, session, 180)
        assert preview['remaining_after_bytes'] == gb_to_bytes(100)
        # Usage increases but the same cap, amount and valid limits remain.
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(81)
        consent.authorize(db, token, session, 'increase', params)
        before = partner.balance_toman
        updated, charge = increase(db, partner, sub, client, cap=180)
        assert charge.toman == preview['toman'] and updated.traffic_cap_gb == 180
        assert partner.balance_toman == before-charge.toman
        # The same signed request is not charged a second time.
        updated, repeated = increase(db, partner, sub, client, cap=180)
        assert repeated.toman == charge.toman and partner.balance_toman == before-charge.toman
        db.info.pop('financial_consent')
        # More usage now means the approved minimum remainder no longer holds.
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(175)
        params, token, _ = _approved_increase(db, partner, product, sub, client, session, 190)
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(181)
        consent.authorize(db, token, session, 'increase', params)
        before = partner.balance_toman
        with pytest.raises(consent.ConsentConflict):
            increase(db, partner, sub, client, cap=190)
        db.rollback()
        assert partner.balance_toman == before and sub.traffic_cap_gb == 180


@pytest.mark.parametrize('change', ['suspend', 'tariff', 'policy'])
def test_effective_changes_after_quote_do_not_commit(db, sim, change):
    from app.services import consent
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        client.financial_recovery_target = consent.recovery_target(product.panel)
        session = _session(db, 'partner', partner)
        params, token, _ = _approved_increase(db, partner, product, sub, client, session, 110)
        if change == 'suspend':
            partner.sales_suspended = True
        elif change == 'tariff':
            db.add(PartnerProductPolicy(partner_id=partner.id, product_id=product.id, price_per_gb=0))
        else:
            product.allow_increase_gb = False
        db.commit()
        opening = partner.balance_toman
        consent.authorize(db, token, session, 'increase', params)
        with pytest.raises(consent.ConsentConflict):
            increase(db, partner, sub, client, cap=110)
        db.rollback()
        assert partner.balance_toman == opening and sub.traffic_cap_gb == 100


def test_adjustment_preview_is_exact_stale_safe_and_idempotent(db):
    from app.models import AdminUser
    from app.services import consent
    from app.services.subscriptions import adjustment_inputs, admin_adjust, quote_adjustment
    partner, product = seed(db)
    admin = AdminUser(username='review_admin', password_hash='not-a-login-fixture')
    db.add(admin)
    db.commit()
    session = _session(db, 'admin', admin)
    body = dict(partner_id=partner.id, asset='gb', amount=Decimal('2.123456'), product_id=product.id)
    preview = quote_adjustment(db, **body)
    assert (preview['before'], preview['amount'], preview['after']) == ('0', '2.123456', '2.123456')
    inputs = adjustment_inputs(**body)
    signed = consent.issue_adjustment(session, inputs, preview)
    consent.authorize(db, signed, session, 'admin_adjust', inputs)
    actor = Actor('admin', admin.id)
    admin_adjust(db, **body, actor=actor)
    db.commit()
    admin_adjust(db, **body, actor=actor)
    db.commit()
    assert quote_adjustment(db, **body)['before'] == preview['after']
    assert db.scalar(select(func.count()).select_from(WalletLedger)) == 1
    db.info.pop('financial_consent')
    fresh = quote_adjustment(db, **body)
    old = consent.issue_adjustment(session, inputs, fresh)
    admin_adjust(db, **body, actor=actor)
    db.commit()
    consent.authorize(db, old, session, 'admin_adjust', inputs)
    with pytest.raises(consent.ConsentConflict):
        admin_adjust(db, **body, actor=actor)
    db.rollback()
    assert db.scalar(select(func.count()).select_from(WalletLedger)) == 2
