"""Persian/Arabic and ASCII financial input use the same exact validation."""
from decimal import Decimal
import pytest
from pydantic import ValidationError

from app.schemas.dto import ProductUpdate, ProductPartnerUpdate, AdjustIn, QuoteIn, CreateSubIn, OrderPresetIn


def test_localized_limit_and_zero_rate_are_not_missing():
    patch=ProductUpdate(version=1,min_order_gb='۱۲٫۵۰۰۰۰۱',max_order_gb='١٣',min_order_days='۲',price_per_gb='۰')
    assert patch.min_order_gb==Decimal('12.500001') and patch.max_order_gb==Decimal('13') and patch.min_order_days==2
    assert patch.price_per_gb==0 and patch.max_order_days is None
    assert ProductPartnerUpdate(version=1,price_per_gb='۰',price_per_day=None).price_per_gb==0
    for invalid in ['۰','−۱','', '۱۲٫۱۲۳۴۵۶۷', '1,000']:
        with pytest.raises(ValidationError): ProductUpdate(version=1,min_order_gb=invalid)


def test_localized_quote_commit_preset_and_adjustment_agree():
    raw=dict(product_id=1,username='fixture',traffic_cap_gb='۱۲٫۵۰۰۰۰۱',end_date='1405/10/20')
    quote=QuoteIn(action='create',**raw)
    commit=CreateSubIn(**raw)
    assert quote.traffic_cap_gb==commit.traffic_cap_gb==Decimal('12.500001')
    assert OrderPresetIn(title='fixture',traffic_cap_gb='۱۲٫۵',days='٣١').days==31
    assert AdjustIn(asset='gb',amount='−۲٫۲۵',product_id=1).amount==Decimal('-2.25')
