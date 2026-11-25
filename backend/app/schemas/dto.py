from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=200)


class PanelIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    base_url: str
    secure_path: str
    admin_email: str = Field(min_length=3, max_length=200)
    admin_password: str = Field(min_length=1, max_length=200)
    status: Literal["active", "disabled"] = "active"


class PanelUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    base_url: str
    secure_path: str
    admin_email: str = Field(min_length=3, max_length=200)
    admin_password: str | None = None
    status: Literal["active", "disabled"] = "active"


class ProductPolicyFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description: str | None = Field(default=None, max_length=4000)
    archived: bool = False
    min_order_gb: Decimal | None = Field(default=None, gt=0, le=1000000, decimal_places=6)
    max_order_gb: Decimal | None = Field(default=None, gt=0, le=1000000, decimal_places=6)
    min_order_days: int | None = Field(default=None, gt=0, le=3650)
    max_order_days: int | None = Field(default=None, gt=0, le=3650)
    purchase_access: Literal["all", "selected"] = "all"
    allow_create: bool = True
    allow_increase_gb: bool = True
    allow_increase_days: bool = True
    allow_decrease_gb: bool = True
    allow_decrease_days: bool = True
    allow_delete: bool = True
    allow_reset_traffic: bool = True
    allow_reset_link: bool = True
    allow_ban: bool = True
    allow_unban: bool = True


class ProductIn(ProductPolicyFields):
    panel_id: int
    plan_id: int
    name: str = Field(min_length=1, max_length=120)
    email_domain: str = Field(min_length=1, max_length=200)
    price_per_gb: int = Field(ge=0, le=2**63-1)
    price_per_day: int = Field(ge=0, le=2**63-1)
    active: bool = True


class ProductUpdate(ProductPolicyFields):
    version: int = Field(ge=1)
    # Do not apply default fields on PATCH; callers read model_fields_set.
    # Explicit null is invalid for these non-nullable values.
    name: str = Field(default=None, min_length=1, max_length=120)
    email_domain: str = Field(default=None, min_length=1, max_length=200)
    price_per_gb: int = Field(default=None, ge=0, le=2**63-1)
    price_per_day: int = Field(default=None, ge=0, le=2**63-1)
    active: bool = True


class ProductPartnerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=0)
    purchase_allowed: bool | None = None
    price_per_gb: int | None = Field(default=None, ge=0, le=2**63-1)
    price_per_day: int | None = Field(default=None, ge=0, le=2**63-1)


class OrderPresetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=120)
    traffic_cap_gb: Decimal = Field(ge=1, le=1000000, decimal_places=6)
    days: int = Field(ge=1, le=3650)
    sort_order: int = Field(default=0, ge=0, le=2**31-1)
    active: bool = True


class OrderPresetUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)
    title: str = Field(default=None, min_length=1, max_length=120)
    traffic_cap_gb: Decimal = Field(default=None, ge=1, le=1000000, decimal_places=6)
    days: int = Field(default=None, ge=1, le=3650)
    sort_order: int = Field(default=0, ge=0, le=2**31-1)
    active: bool = True


class PartnerIn(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=8, max_length=200)
    display_name: str | None = Field(default=None, max_length=120)
    admin_note: str | None = Field(default=None, max_length=4000)
    sales_suspended: bool = False


class PartnerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)
    username: str = Field(default=None, min_length=3, max_length=64)
    display_name: str | None = Field(default=None, max_length=120)
    admin_note: str | None = Field(default=None, max_length=4000)
    sales_suspended: bool = False


class AdjustIn(BaseModel):
    asset: Literal["toman", "gb", "days"]
    amount: Decimal
    product_id: int | None = None
    consent_token: str = Field(default='', max_length=4096)


class ConfirmationIn(BaseModel):
    consent_token: str = Field(default='', max_length=4096)


class CreateSubIn(ConfirmationIn):
    product_id: int
    username: str
    traffic_cap_gb: Decimal = Field(ge=1)
    end_date: str
    note: str | None = None


class ChangeSubIn(ConfirmationIn):
    traffic_cap_gb: Decimal | None = None
    end_date: str | None = None


class NoteIn(BaseModel):
    note: str | None = None


class ResolveOperationIn(BaseModel):
    decision: Literal["close", "retry"]
    note: str | None = Field(default=None, max_length=500)
    accept_shortfall: bool = False
    seen_updated_at: str | None = Field(default=None, max_length=64)


class QuoteIn(BaseModel):
    username: str | None = None
    note: str | None = None
    action: Literal["create", "increase", "decrease", "delete", "reset_traffic"]
    product_id: int | None = None
    subscription_id: int | None = None
    traffic_cap_gb: Decimal | None = None
    end_date: str | None = None
