"""Run a public stable and candidate API archive against the same disposable SQLite DB.

Pass the two extracted archives after installing their backend packages in .venv.
The panel is the project's HTTP simulator. All credentials and DBs are temporary.
"""
import argparse
from contextlib import contextmanager
from datetime import timedelta
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import tempfile
import time

import httpx

from app.core.timeutil import format_jalali_date, today_tehran
from local_http import local_server
from v2lab.server import ADMIN_EMAIL, ADMIN_PASSWORD, SECURE_PATH


@contextmanager
def archive_api(archive, work, config):
    binary = archive / '.venv/bin/python'
    env = {key: os.environ[key] for key in ('PATH', 'TMPDIR') if key in os.environ}
    env.update(config, PYTHONDONTWRITEBYTECODE='1', PYTHONPATH=str(archive / 'backend'))
    with tempfile.TemporaryFile() as log:
        child = subprocess.Popen([str(binary), '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1',
                                  '--port', '0', '--no-access-log'], cwd=work, env=env, stdout=log, stderr=log)
        try:
            end = time.monotonic() + 35
            while time.monotonic() < end and child.poll() is None:
                log.seek(0)
                listening = re.search(rb'Uvicorn running on (http://127\.0\.0\.1:\d+)', log.read())
                if listening:
                    with httpx.Client(base_url=listening[1].decode() + '/api/', timeout=15, trust_env=False) as client:
                        yield client
                    return
                time.sleep(.1)
            raise RuntimeError('Archive API did not start')
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)


def call(client, route, body=None, token=None, expect=200):
    response = client.request('GET' if body is None else 'POST', route, json=body,
                              headers={'Authorization': f'Bearer {token}'} if token else {})
    assert response.status_code == expect, f'{route}: HTTP {response.status_code} expected {expect}'
    return response.json()


def login(client, role, user, password):
    return call(client, f'{role}/auth/login', {'username': user, 'password': password})['access_token']


def snapshot(db):
    projections = {
        'wallet': 'SELECT id, username, balance_toman, banned FROM partners ORDER BY id',
        'credit': 'SELECT partner_id, product_id, credit_gb, credit_days FROM partner_product_credits ORDER BY id',
        'ledger': 'SELECT id, partner_id, asset, amount, product_id, reason, subscription_id FROM wallet_ledgers ORDER BY id',
        'subscription': 'SELECT id, username, partner_id, product_id, v2_user_id, traffic_cap_gb, expired_at, email_domain, plan_id FROM subscriptions ORDER BY id',
        'operations': 'SELECT id, partner_id, product_id, subscription_id, kind, status FROM panel_operations ORDER BY id',
    }
    with sqlite3.connect(db) as raw:
        assert raw.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        assert raw.execute('PRAGMA foreign_key_check').fetchall() == []
        revision = raw.execute('SELECT version_num FROM alembic_version').fetchone()[0]
        return revision, {key: raw.execute(sql).fetchall() for key, sql in projections.items()}


def establish(old, lab, password):
    admin = login(old, 'admin', 'staging_admin', password)
    partner = call(old, 'admin/partners', {'username': 'upgrade_fixture', 'password': password}, admin)
    banned = call(old, 'admin/partners', {'username': 'banned_fixture', 'password': password}, admin)
    call(old, f'admin/partners/{banned["id"]}/ban', {}, admin)
    panel = call(old, 'admin/panels', {'name': 'Upgrade simulator', 'base_url': lab, 'secure_path': SECURE_PATH,
                                      'admin_email': ADMIN_EMAIL, 'admin_password': ADMIN_PASSWORD}, admin)
    product = call(old, 'admin/products', {'name': 'Upgrade product', 'panel_id': panel['id'], 'plan_id': 7,
                  'email_domain': 'upgrade.example.test', 'price_per_gb': 1200, 'price_per_day': 110}, admin)['product']
    endpoint = f'admin/partners/{partner["id"]}/adjust'
    call(old, endpoint, {'asset': 'toman', 'amount': 50000}, admin)
    call(old, endpoint, {'asset': 'gb', 'amount': 6, 'product_id': product['id']}, admin)
    call(old, endpoint, {'asset': 'days', 'amount': 2, 'product_id': product['id']}, admin)
    token = login(old, 'partner', 'upgrade_fixture', password)
    body = {'product_id': product['id'], 'username': 'historical_fixture', 'traffic_cap_gb': 4,
            'end_date': format_jalali_date(today_tehran() + timedelta(days=12))}
    first_quote = call(old, 'partner/subscriptions/quote', {'action': 'create', **body}, token)
    created = call(old, 'partner/subscriptions', {**body, 'consent_token': first_quote['consent_token']}, token)
    next_body = {**body, 'username': 'after_upgrade_fixture'}
    quoted = call(old, 'partner/subscriptions/quote', {'action': 'create', **next_body}, token)
    return admin, token, created, next_body, quoted['consent_token']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stable', type=Path)
    parser.add_argument('candidate', type=Path)
    args = parser.parse_args()
    stable, candidate = args.stable.resolve(), args.candidate.resolve()
    stable_metadata = json.loads((stable / 'PACKAGE.json').read_text())
    candidate_metadata = json.loads((candidate / 'PACKAGE.json').read_text())
    assert stable_metadata != candidate_metadata
    for metadata in (stable_metadata, candidate_metadata):
        assert re.fullmatch(r'[0-9a-f]{40}', metadata['commit'])
    with tempfile.TemporaryDirectory(prefix='pc-archive-upgrade-') as temp:
        work = Path(temp)
        db = work / 'fixture.db'
        password = secrets.token_urlsafe(25)
        with local_server(work, 'v2lab.server:app') as (lab, _):
            config = {'DATABASE_URL': f'sqlite:///{db}', 'SECRET_KEY': secrets.token_hex(32),
                      'ADMIN_USERNAME': 'staging_admin', 'ADMIN_PASSWORD': password, 'PANEL_PRIVATE_ORIGINS': lab}
            with archive_api(stable, work, config) as old:
                admin, partner, first, body, approval = establish(old, lab, password)
            old_revision, before = snapshot(db)
            assert old_revision == '0005_security_state'
            with archive_api(candidate, work, config) as new:
                new_revision, retained = snapshot(db)
                assert new_revision != old_revision
                assert retained == before
                call(new, 'admin/me', token=admin, expect=401)
                call(new, 'partner/me', token=partner, expect=401)
                call(new, 'partner/subscriptions', {**body, 'consent_token': approval}, partner, expect=401)
                new_admin = login(new, 'admin', 'staging_admin', password)
                assert call(new, 'admin/me', token=new_admin)['username'] == 'staging_admin'
                new_partner = login(new, 'partner', 'upgrade_fixture', password)
                call(new, 'partner/subscriptions', {**body, 'consent_token': approval}, new_partner, expect=409)
                assert snapshot(db) == (new_revision, retained)
                live = call(new, f'partner/subscriptions/{first["id"]}', token=new_partner)
                assert live['v2_user_id'] == first['v2_user_id'] and live['subscribe_url'] and not live['live_error']
                fresh = call(new, 'partner/subscriptions/quote', {'action': 'create', **body}, new_partner)
                new_request = {**body, 'consent_token': fresh['consent_token']}
                created = call(new, 'partner/subscriptions', new_request, new_partner)
                assert call(new, 'partner/subscriptions', new_request, new_partner)['id'] == created['id']
                assert call(new, 'partner/me', token=new_partner)['balance_toman'] == before['wallet'][0][2] - fresh['toman']
                _, after = snapshot(db)
                assert len(after['subscription']) == len(before['subscription']) + 1
                assert len(after['operations']) == len(before['operations']) + 1
            print(json.dumps({'stable': stable_metadata, 'candidate': candidate_metadata, 'oldRevision': old_revision,
                              'newRevision': new_revision, 'preservedRows': {k: len(v) for k, v in before.items()},
                              'legacySessions': '401', 'legacyApprovalOnFreshSession': '409',
                              'freshApproval': '200 and replay retained exactly one operation',
                              'panel': 'real local HTTP simulator'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
