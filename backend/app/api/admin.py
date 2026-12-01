import re
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import and_, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, load_only, selectinload

from app.api.deps import current_admin
from app.core.crypto import encrypt_secret
from app.core.deps import get_db, writes_on_get
from app.core.errors import AppError, public_error
from app.core.search import contains_text
from app.core.security import (
    authenticate_account,
    hash_password,
    revoke_token,
)
from app.core.timeutil import utcnow
from app.models import (AdminUser, OrderPreset, Panel, Partner, PartnerProductCredit, PartnerProductPolicy,
                        Product, Subscription, WalletLedger)
from app.schemas.dto import (
    AdjustIn,
    LoginIn,
    NoteIn,
    PanelIn,
    PanelUpdate,
    PartnerBanIn,
    PartnerIn,
    PartnerUpdate,
    ProductIn,
    ProductPartnerUpdate,
    ProductUpdate,
    OrderPresetIn,
    OrderPresetUpdate,
    ResolveOperationIn,
    ResolvePartnerBanTargetIn,
)
from app.services.panels import (
    client_for_panel,
    normalize_base_url,
    normalize_domain,
    normalize_secure_path,
    plan_warnings,
)
from app.services.billing import dec_str
from app.services import partner_ban as partner_batches
from app.services.partner_directory import PartnerStatus, partner_filters
from app.services.reporting import wallet_identity
from app.services.present import present_ledger, present_panel, present_preset, present_product, present_subscription
from app.services.product_edit import conflict, nonblank, update_product_fields
from app.services.product_policy import (EffectivePolicy, LIMIT_FIELDS, lock_product, relation_view, resolve_policy,
                                         row_lock, validate_limits)
from app.services.present import present_live
from app.services.subscriptions import (
    Actor,
    admin_adjust,
    get_subscription,
    set_subscription_ban,
    update_note,
)

router = APIRouter(prefix="/admin", tags=["admin"])


def _admin_actor(admin: AdminUser) -> Actor:
    return Actor("admin", admin.id)


@router.post("/auth/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    admin, token = authenticate_account(db, "admin", body.username, body.password,
                                        request.client.host if request.client else "-",
                                        request.headers.get("user-agent", ""))
    return {
        "access_token": token,
        "token_type": "bearer",
        "username": admin.username,
        "role": "admin",
    }


@router.post("/auth/logout")
def logout(request: Request, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    from app.core.deps import _bearer

    revoke_token(_bearer(request), "admin", db)
    return {"ok": True}


@router.get("/me")
def me(admin: AdminUser = Depends(current_admin)):
    return {"id": admin.id, "username": admin.username, "role": "admin"}


@router.get("/dashboard")
def dashboard(db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    total = db.scalar(select(func.count()).select_from(Subscription)) or 0
    return {
        "panels": db.scalar(select(func.count()).select_from(Panel)) or 0,
        "products": db.scalar(select(func.count()).select_from(Product)) or 0,
        "partners": db.scalar(select(func.count()).select_from(Partner)) or 0,
        "subscriptions": total,
        "banned_partners": db.scalar(select(func.count()).select_from(Partner).where(Partner.banned.is_(True))) or 0,
    }


@router.get("/panels")
def list_panels(db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    rows = db.scalars(select(Panel).order_by(Panel.id.desc())).all()
    return {"items": [present_panel(row) for row in rows]}


@router.post("/panels")
def create_panel(body: PanelIn, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    panel = Panel(
        name=body.name.strip(),
        base_url=normalize_base_url(body.base_url),
        secure_path=normalize_secure_path(body.secure_path),
        admin_email=body.admin_email.strip(),
        admin_password_enc=encrypt_secret(body.admin_password),
        status=body.status,
    )
    db.add(panel)
    db.flush()
    return present_panel(panel)


@router.put("/panels/{panel_id}")
def update_panel(
    panel_id: int,
    body: PanelUpdate,
    db: Session = Depends(get_db),
    _: AdminUser = Depends(current_admin),
):
    panel = db.get(Panel, panel_id, with_for_update=True)
    if panel is None:
        raise AppError("پنل پیدا نشد", 404)
    base_url = normalize_base_url(body.base_url)
    secure_path = normalize_secure_path(body.secure_path)
    if (base_url, secure_path) != (panel.base_url, panel.secure_path):
        partner_batches.ensure_panel_destination_can_change(db, panel_id)
    panel.name = body.name.strip()
    panel.base_url = base_url
    panel.secure_path = secure_path
    panel.admin_email = body.admin_email.strip()
    panel.status = body.status
    if body.admin_password:
        panel.admin_password_enc = encrypt_secret(body.admin_password)
        panel.last_ok_at = None
    panel.updated_at = utcnow()
    return present_panel(panel)


@router.post("/panels/{panel_id}/test")
def test_panel(panel_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    panel = db.get(Panel, panel_id)
    if panel is None:
        raise AppError("پنل پیدا نشد", 404)
    if panel.status == "disabled":
        raise AppError("پنل غیرفعال است. اول آن را فعال کنید")
    try:
        with client_for_panel(panel) as gateway:
            gateway.login()
            plans = gateway.fetch_plans()
    except AppError as exc:
        panel.status = "error"
        panel.updated_at = utcnow()
        db.commit()
        raise AppError(exc.message, exc.status_code) from exc
    panel.status = "active"
    panel.last_ok_at = utcnow()
    panel.updated_at = utcnow()
    return {"ok": True, "plan_count": len(plans), "panel": present_panel(panel)}


@router.get("/panels/{panel_id}/plans")
@writes_on_get
def panel_plans(panel_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    panel = db.get(Panel, panel_id)
    if panel is None:
        raise AppError("پنل پیدا نشد", 404)
    try:
        with client_for_panel(panel) as gateway:
            plans = gateway.fetch_plans()
    except AppError as exc:
        panel.status = "error"
        panel.updated_at = utcnow()
        db.commit()
        raise AppError(exc.message, exc.status_code) from exc
    panel.status = "active"
    panel.last_ok_at = utcnow()
    items = []
    for plan in plans:
        warnings = plan_warnings(plan, "example.com")
        items.append(
            {
                "id": int(plan["id"]),
                "name": plan.get("name"),
                "transfer_enable": plan.get("transfer_enable"),
                "device_limit": plan.get("device_limit"),
                "speed_limit": plan.get("speed_limit"),
                "group_id": plan.get("group_id"),
                "reset_traffic_method": plan.get("reset_traffic_method"),
                "warnings": [item for item in warnings if "reset_traffic" in item or "ریست" in item],
            }
        )
    return {"items": items}


@router.get("/products")
def list_products(db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    rows = (
        db.execute(select(Product).options(joinedload(Product.panel), selectinload(Product.presets)).order_by(Product.id.desc()))
        .unique()
        .scalars()
        .all()
    )
    return {"items": [present_product(row, exact_prices=True) for row in rows]}


@router.post("/products")
def create_product(body: ProductIn, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    panel = db.get(Panel, body.panel_id)
    if panel is None:
        raise AppError("پنل پیدا نشد", 404)
    domain = normalize_domain(body.email_domain)
    name = nonblank(body.name, "نام محصول")
    validate_limits(**{field: getattr(body, field) for field in LIMIT_FIELDS})
    exists = db.scalar(
        select(Product.id).where(Product.panel_id == panel.id, Product.plan_id == body.plan_id)
    )
    if exists:
        raise AppError("این پلن قبلاً روی همین پنل به محصول وصل شده")
    try:
        with client_for_panel(panel) as gateway:
            plan = gateway.get_plan(body.plan_id)
    except AppError as exc:
        panel.status = "error"
        panel.updated_at = utcnow()
        db.commit()
        raise AppError(exc.message, exc.status_code) from exc
    panel.status = "active"
    panel.last_ok_at = utcnow()
    product = Product(**{**body.model_dump(), "panel_id": panel.id, "name": name, "email_domain": domain})
    db.add(product)
    try:
        db.flush()
        result = {"product": present_product(product, exact_prices=True), "warnings": plan_warnings(plan, domain)}
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise AppError("این پلن قبلاً روی همین پنل به محصول وصل شده", 409) from exc
    return result


@router.get("/products/{product_id}")
def get_product(product_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    product = db.get(Product, product_id)
    if product is None:
        raise AppError("محصول پیدا نشد", 404)
    return present_product(product, exact_prices=True)


@router.patch("/products/{product_id}")
@router.put("/products/{product_id}")  # Legacy path, same mandatory version and scoped edits.
def update_product(
    product_id: int,
    body: ProductUpdate,
    db: Session = Depends(get_db),
    _: AdminUser = Depends(current_admin),
):
    product, warnings = update_product_fields(
        db, product_id, body.version, body.model_dump(exclude_unset=True, exclude={"version"}), client_for_panel,
    )
    result = {"product": present_product(product, exact_prices=True), "warnings": warnings}
    db.commit()
    return result


@router.get("/products/{product_id}/partners")
def product_partners(
    product_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin),
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
    q: Annotated[str, Query(max_length=120)] = "", status: PartnerStatus = "all",
):
    product = db.get(Product, product_id)
    if product is None:
        raise AppError("محصول پیدا نشد", 404)
    filters = partner_filters(q, status)
    total = db.scalar(select(func.count()).select_from(Partner).where(*filters))
    rows = db.execute(
        select(Partner, PartnerProductPolicy)
        .outerjoin(PartnerProductPolicy, and_(
            PartnerProductPolicy.partner_id == Partner.id, PartnerProductPolicy.product_id == product_id,
        ))
        .options(load_only(Partner.id, Partner.username, Partner.display_name, Partner.banned, Partner.sales_suspended))
        .where(*filters).order_by(Partner.username, Partner.id).limit(limit).offset(offset)
    )
    return {"items": [relation_view(EffectivePolicy(product, partner, relation)) for partner, relation in rows],
            "total": total, "limit": limit, "offset": offset}


@router.get("/products/{product_id}/partners/{partner_id}")
def get_product_partner(product_id: int, partner_id: int, db: Session = Depends(get_db),
                        _: AdminUser = Depends(current_admin)):
    product = db.get(Product, product_id)
    partner = db.get(Partner, partner_id)
    if product is None or partner is None:
        raise AppError("محصول یا همکار پیدا نشد", 404)
    return relation_view(resolve_policy(db, product, partner))


@router.patch("/products/{product_id}/partners/{partner_id}")
def update_product_partner(product_id: int, partner_id: int, body: ProductPartnerUpdate,
                           db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    # Same lock order used by the financial flows: partner then product.
    partner = db.scalar(row_lock(db, select(Partner).where(Partner.id == partner_id)))
    if partner is None:
        raise AppError("همکار پیدا نشد", 404)
    product = lock_product(db, product_id)
    policy = resolve_policy(db, product, partner, lock=True)
    row = policy.relation
    if body.version != (row.version if row else 0):
        raise conflict()
    changes = body.model_dump(exclude_unset=True, exclude={"version"})
    if row is None and changes:
        row = PartnerProductPolicy(partner_id=partner.id, product_id=product.id, **changes)
        db.add(row)
    elif row is not None:
        changed = {field: value for field, value in changes.items() if getattr(row, field) != value}
        if changed:
            for field, value in changed.items():
                setattr(row, field, value)
            row.version += 1
    db.flush()
    result = relation_view(EffectivePolicy(product, partner, row))
    db.commit()
    return result


@router.post("/products/{product_id}/presets")
def create_preset(product_id: int, body: OrderPresetIn, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    product = lock_product(db, product_id)
    row = OrderPreset(product_id=product.id, **{**body.model_dump(), "title": nonblank(body.title, "عنوان الگو")})
    db.add(row)
    db.flush()
    result = present_preset(row)
    db.commit()
    return result


def _locked_preset(db: Session, product_id: int, preset_id: int, version: int) -> OrderPreset:
    lock_product(db, product_id)
    row = db.scalar(row_lock(db, select(OrderPreset).where(
        OrderPreset.product_id == product_id, OrderPreset.id == preset_id,
    )))
    if row is None:
        raise AppError("الگوی سفارش پیدا نشد", 404)
    if row.version != version:
        raise conflict()
    return row


@router.patch("/products/{product_id}/presets/{preset_id}")
def update_preset(product_id: int, preset_id: int, body: OrderPresetUpdate,
                  db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    row = _locked_preset(db, product_id, preset_id, body.version)
    updates = body.model_dump(exclude_unset=True, exclude={"version"})
    if "title" in updates:
        updates["title"] = nonblank(updates["title"], "عنوان الگو")
    changed = {field: value for field, value in updates.items() if getattr(row, field) != value}
    if changed:
        for field, value in changed.items():
            setattr(row, field, value)
        row.version += 1
    db.flush()
    result = present_preset(row)
    db.commit()
    return result


@router.delete("/products/{product_id}/presets/{preset_id}")
def delete_preset(product_id: int, preset_id: int, version: int = Query(ge=1),
                  db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    db.delete(_locked_preset(db, product_id, preset_id, version))
    db.commit()
    return {"ok": True}


def _partner_username(value: str) -> str:
    username = value.strip()
    if not re.fullmatch(r"[A-Za-z0-9_.\-]{3,64}", username):
        raise AppError("نام کاربری همکار فقط حروف انگلیسی، عدد، _ ، . و - است")
    return username


def _partner_credits(db: Session, partner: Partner) -> list[dict]:
    products = (
        db.execute(select(Product).options(joinedload(Product.panel), selectinload(Product.presets)).order_by(Product.id))
        .unique()
        .scalars()
        .all()
    )
    credits = {
        row.product_id: row
        for row in db.scalars(
            select(PartnerProductCredit).where(PartnerProductCredit.partner_id == partner.id)
        ).all()
    }
    relations = {row.product_id: row for row in db.scalars(select(PartnerProductPolicy).where(
        PartnerProductPolicy.partner_id == partner.id)).all()}
    items = []
    for product in products:
        credit = credits.get(product.id)
        items.append(
            {
                **present_product(product, exact_prices=True),
                "credit_gb": dec_str(credit.credit_gb) if credit else "0",
                "credit_days": int(credit.credit_days) if credit else 0,
                "relation": relation_view(EffectivePolicy(product, partner, relations.get(product.id))),
            }
        )
    return items


@router.get("/partners")
def list_partners(
    db: Session = Depends(get_db), _: AdminUser = Depends(current_admin),
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
    q: Annotated[str, Query(max_length=120)] = "", status: PartnerStatus = "all",
):
    filters = partner_filters(q, status)
    total = db.scalar(select(func.count()).select_from(Partner).where(*filters))
    rows = db.execute(
        select(Partner.id, Partner.username, Partner.display_name, Partner.balance_toman, Partner.banned, Partner.sales_suspended)
        .where(*filters).order_by(Partner.id.desc()).limit(limit).offset(offset)
    ).mappings().all()
    counts = dict(db.execute(select(Subscription.partner_id, func.count())
        .where(Subscription.partner_id.in_([row.id for row in rows])).group_by(Subscription.partner_id)).all()) if rows else {}
    return {"items": [{**row, "subscription_count": counts.get(row.id, 0)} for row in rows],
            "total": total, "limit": limit, "offset": offset}


def present_ledger_created(partner: Partner) -> str | None:
    from app.core.timeutil import format_datetime_jalali

    return format_datetime_jalali(partner.created_at)


def _partner_view(partner: Partner, subscription_count: int) -> dict:
    return {
        "id": partner.id,
        "username": partner.username,
        "display_name": partner.display_name,
        "admin_note": partner.admin_note,
        "balance_toman": int(partner.balance_toman),
        "banned": bool(partner.banned),
        "sales_suspended": bool(partner.sales_suspended),
        "created_jalali": present_ledger_created(partner),
        "subscription_count": int(subscription_count),
        "version": int(partner.version or 1),
    }


def _partner_detail(db: Session, partner: Partner, viewer: AdminUser) -> dict:
    count = db.scalar(select(func.count()).select_from(Subscription).where(Subscription.partner_id == partner.id)) or 0
    return {**_partner_view(partner, count), **wallet_identity("admin", viewer.id, partner.id, partner.balance_toman), "credits": _partner_credits(db, partner)}


@router.post("/partners")
def create_partner(body: PartnerIn, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    username = _partner_username(body.username)
    if db.scalar(select(Partner.id).where(Partner.username == username)):
        raise AppError("این نام کاربری قبلاً ثبت شده")
    partner = Partner(username=username, password_hash=hash_password(body.password), balance_toman=0, banned=False,
                      display_name=body.display_name, admin_note=body.admin_note, sales_suspended=body.sales_suspended)
    db.add(partner)
    try:
        db.flush()
        result = _partner_view(partner, 0)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise AppError("این نام کاربری قبلاً ثبت شده", 409) from exc
    return result


@router.get("/partners/{partner_id}")
def get_partner(partner_id: int, db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    partner = db.get(Partner, partner_id)
    if partner is None:
        raise AppError("همکار پیدا نشد", 404)
    return _partner_detail(db, partner, admin)


@router.patch("/partners/{partner_id}")
def update_partner(partner_id: int, body: PartnerUpdate, db: Session = Depends(get_db),
                   admin: AdminUser = Depends(current_admin)):
    partner = db.scalar(row_lock(db, select(Partner).where(Partner.id == partner_id)))
    if partner is None:
        raise AppError("همکار پیدا نشد", 404)
    if partner.version != body.version:
        raise conflict()
    updates = body.model_dump(exclude_unset=True, exclude={"version"})
    if "username" in updates:
        updates["username"] = _partner_username(updates["username"])
        if db.scalar(select(Partner.id).where(Partner.username == updates["username"], Partner.id != partner.id)):
            raise AppError("این نام کاربری قبلاً ثبت شده", 409)
    changes = {field: value for field, value in updates.items() if getattr(partner, field) != value}
    if changes:
        for field, value in changes.items():
            setattr(partner, field, value)
        partner.version += 1
        partner.updated_at = utcnow()
    try:
        db.flush()
        result = _partner_detail(db, partner, admin)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise AppError("این نام کاربری قبلاً ثبت شده", 409) from exc
    return result


@router.patch("/partners/{partner_id}/products/{product_id}")
def update_partner_product(partner_id: int, product_id: int, body: ProductPartnerUpdate,
                           db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    return update_product_partner(product_id, partner_id, body, db, admin)


def _adjustment_session(request: Request) -> dict:
    from app.core.deps import _bearer
    from app.core.security import decode_token

    try:
        return decode_token(_bearer(request), "admin")
    except ValueError:
        raise AppError("نشست نامعتبر است", 401) from None


@router.post("/partners/{partner_id}/adjust/quote")
def preview_adjustment(partner_id: int, body: AdjustIn, request: Request, db: Session = Depends(get_db),
                       admin: AdminUser = Depends(current_admin)):
    from app.services import consent
    from app.services.subscriptions import adjustment_inputs, quote_adjustment

    result = quote_adjustment(db, partner_id=partner_id, asset=body.asset, amount=body.amount,
                              product_id=body.product_id)
    inputs = adjustment_inputs(partner_id, body.asset, body.amount, body.product_id)
    result["consent_token"] = consent.issue_adjustment(_adjustment_session(request), inputs, result)
    return result


@router.post("/partners/{partner_id}/adjust")
def adjust_partner(
    partner_id: int,
    body: AdjustIn,
    request: Request,
    db: Session = Depends(get_db),
    admin: AdminUser = Depends(current_admin),
):
    from app.services import consent
    from app.services.subscriptions import adjustment_inputs

    inputs = adjustment_inputs(partner_id, body.asset, body.amount, body.product_id)
    consent.authorize(db, body.consent_token, _adjustment_session(request), "admin_adjust", inputs)
    # Session revocation/password change locks this owner row first. Keep it
    # held until the adjustment and its idempotency marker have committed.
    db.scalar(select(AdminUser).where(AdminUser.id == admin.id).with_for_update())
    partner = admin_adjust(
        db,
        partner_id=partner_id,
        asset=body.asset,
        amount=body.amount,
        product_id=body.product_id,
        actor=_admin_actor(admin),
    )
    result = {
        "id": partner.id,
        "balance_toman": int(partner.balance_toman),
        "credits": _partner_credits(db, partner),
    }
    # Commit the credit and its ledger entry before acknowledging the adjustment.
    db.commit()
    return result


def _ban_request(response, body, db, admin, partner_id, banned):
    # A cached client treats every successful response as completion.
    if body is None:
        raise AppError(partner_batches.MODE_REQUIRED, 409)
    result = partner_batches.accept(db, partner_id=partner_id, banned=banned, actor=_admin_actor(admin))
    response.headers["Location"] = "/api" + result["status_url"]
    return result


@router.put("/partners/{partner_id}/account-access/{action}")
def account_access(partner_id: int, action: Literal["ban", "unban"],
                   db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    return partner_batches.set_account_ban(db, partner_id, action == "ban")


@router.post("/partners/{partner_id}/ban")
@router.post("/partners/{partner_id}/unban")
def obsolete_combined_ban(partner_id: int, _: AdminUser = Depends(current_admin)):
    # Cached clients were written for a combined mutation.
    raise AppError(partner_batches.MODE_REQUIRED, 409)


@router.post("/partners/{partner_id}/subscription-ban", status_code=202)
def ban_partner(partner_id: int, response: Response, body: PartnerBanIn | None = None,
                db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    return _ban_request(response, body, db, admin, partner_id, True)


@router.post("/partners/{partner_id}/subscription-unban", status_code=202)
def unban_partner(partner_id: int, response: Response, body: PartnerBanIn | None = None,
                  db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    return _ban_request(response, body, db, admin, partner_id, False)


@router.get("/partners/{partner_id}/ban-job")
def ban_job(partner_id: int, operation_id: int | None = Query(None, ge=1),
            db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    result = partner_batches.status_for_partner(db, partner_id, operation_id)
    if result["job"] and (result["job"]["attention"] or result["job"]["retrying"]):
        result["job"]["issues"] = partner_batches.issue_sample(db, result["job"]["id"])
        result["job"]["can_retry"] = result["job"]["can_retry"] and partner_batches.has_retryable_issue(db, result["job"]["id"])
    return result


@router.post("/partners/{partner_id}/ban-job/{operation_id}/retry", status_code=202)
def retry_ban_job(partner_id: int, operation_id: int, response: Response,
                  db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    result = partner_batches.retry(db, partner_id, operation_id)
    response.headers["Location"] = "/api" + result["status_url"]
    return result


@router.post("/partners/{partner_id}/ban-job/{operation_id}/targets/{subscription_id}/resolve", status_code=202)
def resolve_ban_target(partner_id: int, operation_id: int, subscription_id: int, response: Response,
                       body: ResolvePartnerBanTargetIn, db: Session = Depends(get_db),
                       admin: AdminUser = Depends(current_admin)):
    result = partner_batches.resolve_target(db, partner_id, operation_id, subscription_id, actor_id=admin.id,
                                            review_ref=body.review_ref, action=body.action, note=body.note)
    response.headers["Location"] = "/api" + result["status_url"]
    return result


@router.get("/subscriptions")
def list_subscriptions(
    request: Request,
    db: Session = Depends(get_db),
    _: AdminUser = Depends(current_admin),
    q: str | None = None,
    partner_id: int | None = None,
    product_id: int | None = None,
    panel_id: int | None = None,
    status: str | None = None,
    expiry_from: str | None = None,
    expiry_to: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    if "presence" in request.query_params:
        raise AppError("فیلتر آنلاین حذف شده است. صفحه را تازه‌سازی کنید.", 410)
    from app.services.subscription_filters import predicates
    filters = predicates(partner_id=partner_id, product_id=product_id, panel_id=panel_id, q=q,
                         status=status, expiry_from=expiry_from, expiry_to=expiry_to)
    query = select(Subscription).where(*filters).options(
        joinedload(Subscription.partner), joinedload(Subscription.product).joinedload(Product.panel),
    )
    total = db.scalar(select(func.count()).select_from(Subscription).where(*filters)) or 0
    rows = db.scalars(query.order_by(Subscription.id.desc()).limit(limit).offset(offset)).unique().all()
    return {"items": [present_subscription(row) for row in rows], "total": total}


@router.get("/subscriptions/{sub_id}")
def subscription_detail(sub_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    sub = get_subscription(db, sub_id)
    try:
        with client_for_panel(sub.product.panel) as gateway:
            data = present_live(sub, gateway)
    except AppError as exc:
        data = present_subscription(sub)
        data.update(used_gb=None, upload_gb=None, download_gb=None, subscribe_url=None, live_error=public_error(exc))
    return data


@router.post("/subscriptions/{sub_id}/ban")
def ban_subscription(sub_id: int, db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    sub = get_subscription(db, sub_id)
    with client_for_panel(sub.product.panel) as gateway:
        updated = set_subscription_ban(
            db, sub_id=sub_id, partner_id=None, banned=True, actor=_admin_actor(admin), gateway=gateway
        )
    result = present_subscription(updated)
    db.commit()
    return result


@router.post("/subscriptions/{sub_id}/unban")
def unban_subscription(sub_id: int, db: Session = Depends(get_db), admin: AdminUser = Depends(current_admin)):
    sub = get_subscription(db, sub_id)
    with client_for_panel(sub.product.panel) as gateway:
        updated = set_subscription_ban(
            db, sub_id=sub_id, partner_id=None, banned=False, actor=_admin_actor(admin), gateway=gateway
        )
    result = present_subscription(updated)
    db.commit()
    return result


@router.post("/subscriptions/{sub_id}/note")
def note_subscription(
    sub_id: int,
    body: NoteIn,
    db: Session = Depends(get_db),
    _: AdminUser = Depends(current_admin),
):
    sub = update_note(db, sub_id=sub_id, partner_id=None, note=body.note)
    return present_subscription(sub)


@router.get("/operations")
def operations(
    db: Session = Depends(get_db),
    _: AdminUser = Depends(current_admin),
    status: str | None = None,
    limit: int = Query(50, ge=1, le=100),
):
    from app.services.money_sync import list_operations

    return {"items": list_operations(db, status, limit)}


@router.get("/operations/{op_id}")
def operation_detail(op_id: int, db: Session = Depends(get_db), _: AdminUser = Depends(current_admin)):
    from app.models import PanelOperation
    from app.services.money_sync import operation_decision_blocks, operation_panel_state, operation_view

    op = db.get(PanelOperation, op_id)
    if op is None:
        raise AppError("عملیات پیدا نشد", 404)
    view = operation_view(op)
    if op.kind == "partner_ban":
        view["ban_job"] = partner_batches.status_for_partner(db, op.partner_id, op.id)["job"]
        view["panel_state"] = {"available": False, "no_user": True}
        view["decision_blocks"] = {}
        return view
    try:
        view["panel_state"] = operation_panel_state(db, op_id, client_for_panel)
    except AppError as exc:
        view["panel_state"] = {"available": False, "reason": public_error(exc)}
    view["decision_blocks"] = operation_decision_blocks(db.get(PanelOperation, op_id), view["panel_state"])
    return view


@router.post("/operations/{op_id}/resolve")
def resolve_operation(
    op_id: int,
    body: ResolveOperationIn,
    db: Session = Depends(get_db),
    admin: AdminUser = Depends(current_admin),
):
    from app.services.money_sync import resolve_attention

    return resolve_attention(
        db,
        op_id,
        decision=body.decision,
        actor=_admin_actor(admin),
        note=body.note,
        accept_shortfall=body.accept_shortfall,
        seen_updated_at=body.seen_updated_at,
        gateway_factory=client_for_panel,
    )


@router.get("/ledger")
def ledger(
    db: Session = Depends(get_db),
    _: AdminUser = Depends(current_admin),
    partner_id: int | None = None,
    asset: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    query = select(WalletLedger).options(
        joinedload(WalletLedger.partner),
        joinedload(WalletLedger.product),
    )
    count_query = select(func.count()).select_from(WalletLedger)
    if partner_id:
        query = query.where(WalletLedger.partner_id == partner_id)
        count_query = count_query.where(WalletLedger.partner_id == partner_id)
    if asset:
        query = query.where(WalletLedger.asset == asset)
        count_query = count_query.where(WalletLedger.asset == asset)
    total = db.scalar(count_query) or 0
    rows = db.execute(query.order_by(WalletLedger.id.desc()).limit(limit).offset(offset)).unique().scalars().all()
    return {"items": [present_ledger(row) for row in rows], "total": total}
