"""Exercise an actual 0005 SQLite data upgrade and a pre-upgrade backup restore.

Reflected tables deliberately represent the old schema; a current ORM cannot
write the new policy columns into a database whose migration has not run.
"""
from datetime import datetime, timezone
from decimal import Decimal
import sqlite3

from alembic import command
from sqlalchemy import MetaData, insert, select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import make_engine
from app.models import Partner, Product, PartnerProductCredit, Subscription, PanelOperation, WalletLedger
from test_mysql_compatibility import migration_config, migration_head


def legacy_seed(engine, *, username='legacy_fixture', balance=70000, credit_gb=Decimal('1.234567'), with_history=False):
    old = MetaData()
    old.reflect(bind=engine)
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    with engine.begin() as conn:
        panel_id = conn.execute(insert(old.tables['panels']).values(name='old fixture',base_url='http://panel.test',
            secure_path='fixture',admin_email='fixture@example.test',admin_password_enc='fixture-not-a-secret',
            status='active',created_at=now,updated_at=now)).inserted_primary_key[0]
        partner_id = conn.execute(insert(old.tables['partners']).values(username=username,password_hash='fixture-not-a-hash',
            balance_toman=balance,banned=False,created_at=now,updated_at=now)).inserted_primary_key[0]
        product_id = conn.execute(insert(old.tables['products']).values(panel_id=panel_id,plan_id=7,name='محصول قدیمی',
            email_domain='old.example.test',price_per_gb=1000,price_per_day=100,active=True,created_at=now,updated_at=now)).inserted_primary_key[0]
        conn.execute(insert(old.tables['partner_product_credits']).values(partner_id=partner_id,product_id=product_id,
            credit_gb=credit_gb,credit_days=5))
        if with_history:
            inactive_id=conn.execute(insert(old.tables['products']).values(panel_id=panel_id,plan_id=8,name='غیرفعال',
                email_domain='legacy.example.test',price_per_gb=0,price_per_day=0,active=False,created_at=now,updated_at=now)).inserted_primary_key[0]
            conn.execute(insert(old.tables['partner_product_credits']).values(partner_id=partner_id,product_id=inactive_id,credit_gb=0,credit_days=0))
            conn.execute(insert(old.tables['partners']).values(username='legacy_banned',password_hash='fixture',balance_toman=0,banned=True,created_at=now,updated_at=now))
            for remote,domain,plan in [(10,'old.example.test',7),(11,None,None)]:
                sub=conn.execute(insert(old.tables['subscriptions']).values(partner_id=partner_id,product_id=product_id,username=f'fixture_{remote}',
                    v2_user_id=remote,email_domain=domain,plan_id=plan,traffic_cap_gb=10,expired_at=2000000000,banned=False,blocked_by_partner_ban=False,created_at=now,updated_at=now)).inserted_primary_key[0]
                if remote==10:
                    conn.execute(insert(old.tables['panel_operations']).values(partner_id=partner_id,product_id=product_id,subscription_id=sub,
                        kind='increase',status='pending',payload='{"fixture_preserve":true}',created_at=now,updated_at=now))
                    conn.execute(insert(old.tables['wallet_ledgers']).values(partner_id=partner_id,asset='toman',amount=balance,
                        product_id=None,subscription_id=None,reason='admin_adjust',actor_type='admin',actor_id=1,created_at=now))
    return partner_id,product_id


def test_upgrade_preserves_existing_assets_identity_and_pending(tmp_path,monkeypatch):
    db_path=tmp_path/'old.db';backup=tmp_path/'backup.db';restored=tmp_path/'restore.db'
    url=f'sqlite:///{db_path}'
    monkeypatch.setattr(settings,'database_url',url)
    command.upgrade(migration_config(),'0005_security_state')
    engine=make_engine(url)
    partner_id,product_id=legacy_seed(engine,with_history=True)
    engine.dispose()
    with sqlite3.connect(db_path) as source, sqlite3.connect(backup) as target: source.backup(target)
    command.upgrade(migration_config(),'head')
    engine=make_engine(url)
    with Session(engine) as db:
        partner=db.get(Partner,partner_id);product=db.get(Product,product_id)
        assert partner.balance_toman==70000 and not partner.sales_suspended
        assert product.purchase_access=='all' and not product.archived and product.allow_create and product.allow_delete
        assert product.min_order_gb is None and product.max_order_days is None
        assert db.scalar(select(PartnerProductCredit.credit_gb).where(PartnerProductCredit.product_id==product_id))==Decimal('1.234567')
        assert db.scalar(select(Product.active).where(Product.plan_id==8)) is False
        assert db.scalar(select(Partner.banned).where(Partner.username=='legacy_banned')) is True
        assert db.scalar(select(Subscription.email_domain).where(Subscription.v2_user_id==10))=='old.example.test'
        assert db.scalar(select(Subscription.email_domain).where(Subscription.v2_user_id==11)) is None
        assert db.scalar(select(PanelOperation.payload))=='{"fixture_preserve":true}'
        assert db.scalar(select(PanelOperation.status))=='pending'
        assert db.scalar(select(WalletLedger.amount))==Decimal('70000')
        assert db.scalar(text('SELECT version_num FROM alembic_version'))==migration_head()
    engine.dispose()
    with sqlite3.connect(backup) as source, sqlite3.connect(restored) as target: source.backup(target)
    with sqlite3.connect(restored) as db:
        assert db.execute('SELECT version_num FROM alembic_version').fetchone()[0]=='0005_security_state'
        assert db.execute('SELECT balance_toman FROM partners WHERE id=?',(partner_id,)).fetchone()[0]==70000
        assert db.execute('SELECT status FROM panel_operations').fetchone()[0]=='pending'
