from typing import Literal

from sqlalchemy import or_

from app.core.search import contains_text
from app.models import Partner

PartnerStatus = Literal["all", "active", "paused", "banned"]


def partner_search(query: str):
    return or_(contains_text(Partner.username, query), contains_text(Partner.display_name, query))


def partner_filters(query: str, status: PartnerStatus):
    query = query.strip()
    filters = [partner_search(query)] if query else []
    if status == "banned":
        filters.append(Partner.banned.is_(True))
    elif status in ("active", "paused"):
        filters.extend((Partner.banned.is_(False), Partner.sales_suspended.is_(status == "paused")))
    return filters
