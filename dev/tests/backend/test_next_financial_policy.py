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


def test_single_byte_above_max_is_rejected_even_when_rounded_display_matches(db, sim):
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        product.max_order_gb = Decimal('100')
        db.commit()
        sim.users[sub.v2_user_id]['u'] = gb_to_bytes(80)-1
        with pytest.raises(AppError):
            quote(db, partner, product, client, action='increase', sub=sub, cap=180)
        sim.users[sub.v2_user_id]['u'] += 1
        assert quote(db, partner, product, client, action='increase', sub=sub, cap=180)['remaining_after_bytes'] == gb_to_bytes(100)


def test_existing_operation_recovers_same_snapshot_after_policy_and_session_change(db, sim):
    import httpx
    from app.core.security import revoke_account_sessions
    from app.services import consent
    from app.services.money_sync import drive_operation
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        client.financial_recovery_target = consent.recovery_target(product.panel)
        session = _session(db, 'partner', partner)
        params, proof, preview = _approved_increase(db, partner, product, sub, client, session, 110)
        consent.authorize(db, proof, session, 'increase', params)
        opening = partner.balance_toman
        class LostReply:
            def __getattr__(self, name):
                return getattr(client, name)
            def update_user(self, payload):
                client.update_user(payload)
                raise httpx.ReadTimeout('synthetic lost response')
        with pytest.raises(AppError) as pending:
            increase(db, partner, sub, LostReply(), cap=110)
        assert pending.value.status_code == 503
        db.rollback()
        op = db.scalar(select(PanelOperation).where(PanelOperation.kind=='increase'))
        assert op.status == 'pending'
        db.info.pop('financial_consent')
        partner.sales_suspended = True
        product.archived = True
        product.price_per_gb = 9000
        product.allow_increase_gb = False
        revoke_account_sessions(db, 'partner', partner.id)
        db.commit()
        outcome = drive_operation(db, op, client)
        repeated = drive_operation(db, op, client)
        assert outcome['charge'].toman == repeated['charge'].toman == preview['toman']
        db.refresh(partner)
        assert partner.balance_toman == opening-preview['toman']
        assert db.scalar(select(func.count()).select_from(WalletLedger).where(WalletLedger.reason=='increase')) == 1


def test_adjustment_http_replay_and_stale_balance(tmp_path, lab_url):
    """Real API, persistent session and SQLite transaction across two HTTP confirmations."""
    from concurrent.futures import ThreadPoolExecutor
    import httpx
    from local_http import local_server
    from test_stage6_http import api_env, balance, confirmed_adjust, login, payload, prepare, ADMIN

    with local_server(tmp_path, 'app.main:app', env=api_env(tmp_path, lab_url)) as (url, _), \
            httpx.Client(base_url=url, trust_env=False, timeout=10) as api:
        admin, partner, partner_id, _product = prepare(api, lab_url)
        route = f'/api/admin/partners/{partner_id}/adjust'
        args = {'amount': 125, 'asset': 'toman'}
        reviewed = payload(api.post(route + '/quote', headers=admin, json=args))
        assert (reviewed['before'], reviewed['amount'], reviewed['after']) == ('100000', '125', '100125')
        exact = {**args, 'consent_token': reviewed['consent_token']}
        second_admin_session = login(api, 'admin', ADMIN)
        payload(api.post(route, headers=second_admin_session, json=exact), 409)
        payload(api.post(route, headers=admin, json={**exact, 'amount': 126}), 409)
        assert balance(api, partner) == 100000
        with ThreadPoolExecutor(max_workers=2) as workers:
            futures = [workers.submit(api.post, route, headers=admin, json=exact) for _ in range(2)]
            for future in futures:
                payload(future.result())
        assert balance(api, partner) == 100125
        payload(api.post(route, headers=admin, json=exact))
        assert balance(api, partner) == 100125
        reviewed = payload(api.post(route + '/quote', headers=admin, json=args))
        payload(confirmed_adjust(api, route, headers=second_admin_session, json={'amount': 50, 'asset': 'toman'}))
        payload(api.post(route, headers=admin, json={**args, 'consent_token': reviewed['consent_token']}), 409)
        assert balance(api, partner) == 100175
        ledger = payload(api.get('/api/partner/ledger', headers=partner))['items']
        assert sorted((int(row['amount']) for row in ledger if row['reason'] == 'admin_adjust')) == [50, 125, 100000]


def test_completed_nonfinancial_subscription_events_do_not_enter_recovery_or_wallet(db, sim):
    import json
    from app.services.money_sync import list_operations
    from app.services.reporting import timeline
    from app.services.subscriptions import reset_link, set_subscription_ban
    partner, product = seed(db)
    with gateway(sim) as client:
        sub, _, _ = create(db, partner, product, client)
        actor = Actor('partner', partner.id)
        before = partner.balance_toman
        ledger = db.scalars(select(WalletLedger.id).order_by(WalletLedger.id)).all()
        for banned in (True, False):
            set_subscription_ban(db, sub_id=sub.id, partner_id=partner.id, banned=banned, actor=actor, gateway=client)
        reset_link(db, sub_id=sub.id, partner_id=partner.id, gateway=client)
        db.commit()
        rows = db.scalars(select(PanelOperation).where(PanelOperation.kind.in_(('ban', 'unban', 'reset_link'))).order_by(PanelOperation.id)).all()
        assert [op.kind for op in rows] == ['ban', 'unban', 'reset_link']
        for op in rows:
            assert op.status == 'completed' and op.subscription_id == sub.id
            data = json.loads(op.payload)
            assert data['actor_id'] == actor.id and data['actor_type'] == actor.type
            assert not any(key in data for key in ('subscribe_url', 'token', 'charge'))
        assert db.scalars(select(WalletLedger.id).order_by(WalletLedger.id)).all() == ledger
        assert partner.balance_toman == before
        assert [op['kind'] for op in list_operations(db)] == ['create']
        assert sorted(op['kind'] for op in timeline(db, partner.id, sub.id, 10)['items']) == ['ban', 'create', 'reset_link', 'unban']
