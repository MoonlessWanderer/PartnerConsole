"""New list filters use persisted facts, exact scope, and real server pagination."""
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy.orm import Session

from app.api.partner import _list_subs
from app.core.database import Base, make_engine
from app.core.errors import AppError
from app.core.timeutil import end_of_day_ts, format_jalali_date, today_tehran
from app.models import Partner, Subscription
from test_billing import seed


def test_filter_scope_count_dates_and_unknown_consumption(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'filters.db'}")
    Base.metadata.create_all(engine)
    try:
        with Session(engine) as db:
            owner, product = seed(db)
            other = Partner(username="other", password_hash="fixture", balance_toman=0, banned=False)
            db.add(other)
            db.flush()
            today = today_tehran()
            def add(partner, name, remote, days, banned=False):
                row = Subscription(partner_id=partner.id, product_id=product.id, username=name,
                    v2_user_id=remote, traffic_cap_gb=Decimal("30"), expired_at=end_of_day_ts(today+timedelta(days=days)),
                    banned=banned, blocked_by_partner_ban=False)
                db.add(row)
                return row
            soon=add(owner,"soon_sub",11,4)
            add(owner,"later_sub",12,10)
            add(owner,"ending_sub",13,-1)
            add(owner,"banned_sub",14,12,True)
            add(other,"private_sub",15,2)
            db.commit()
            result = _list_subs(db, owner.id, None, 50, 0, product_id=product.id, status="near_expiry")
            assert result['total']==1 and result['items'][0]['id']==soon.id
            assert result['items'][0].get('used_gb') is None
            assert _list_subs(db, owner.id, None, 1, 1)['total']==4
            assert len(_list_subs(db, owner.id, None, 1, 1)['items'])==1
            assert _list_subs(db, owner.id, "15", 50, 0)['total']==0
            assert _list_subs(db, owner.id, "11", 50, 0)['total']==1
            assert _list_subs(db, owner.id, None, 50, 0, status="banned")['total']==1
            assert _list_subs(db, owner.id, None, 50, 0, status="expired")['total']==1
            exact=format_jalali_date(today+timedelta(days=4))
            assert _list_subs(db, owner.id, None, 50, 0, expiry_from=exact, expiry_to=exact)['total']==1
            with pytest.raises(AppError): _list_subs(db, owner.id,None,50,0,expiry_from='invalid')
    finally:
        engine.dispose()
