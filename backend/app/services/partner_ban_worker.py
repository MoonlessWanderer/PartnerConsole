"""Process one bounded checkpoint at a time for account blocking."""

from __future__ import annotations

import logging
import json
import random
from collections import OrderedDict
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from hashlib import sha256
from threading import Event
from uuid import uuid4

from sqlalchemy import case, func, or_, select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.orm import defer, joinedload

from app.core.config import settings
from app.core.errors import PanelCredentialsRejected, PanelRateLimited
from app.core.timeutil import utcnow
from app.integrations.v2board import PanelUserNotFound
from app.models import (Panel, PanelOperation, PartnerBanDecision, PartnerBanJob, PartnerBanPanelGate, PartnerBanTarget,
                        Product, Subscription)
from app.services import partner_ban as batches
from app.services.consent import recovery_target
from app.services.panels import client_for_panel
from app.services.subscriptions import lock_partner_row, panel_email, owns_panel_user

logger = logging.getLogger("partner.ban")

CHUNK = 128
LEASE_MS = 90_000
MAX_ATTEMPTS = 5
MUTABLE_STATES = ("pending", "retry")
RUNNING_STATES = ("discovering", "running", "retry_wait")

MISMATCH = "مالکیت یا نشانی پنل اشتراک با مقصد ثبت‌شده مطابقت ندارد"
AMBIGUOUS = "منشأ مسدودی در پنل قابل تأیید نیست؛ وضعیت اشتراک را بررسی کنید"
HISTORICAL_DESTINATION = "مقصد تاریخی پنل قابل تأیید نیست؛ رفع مسدودی این اشتراک مجاز نیست"
PANEL_DISABLED = "پنل اشتراک غیرفعال است"
PANEL_ERROR = "خواندن یا تغییر وضعیت اشتراک در پنل ناموفق بود"
REMOTE_GONE = "کاربر اشتراک در پنل پیدا نشد"
BAD_REMOTE = "هویت یا وضعیت دریافتی کاربر در پنل نامعتبر است"


class FenceLost(Exception):
    pass


class Paused(Exception):
    """The worker is stopping, or the next request cannot start yet."""


class TargetIssue(Exception):
    """Fixed Persian reasons that may be shown without redaction."""


class ReviewRequired(TargetIssue):
    def __init__(self, fingerprint, *, can_unban=False, reason=AMBIGUOUS):
        super().__init__(reason)
        self.fingerprint = fingerprint
        self.can_unban = can_unban


def _epoch(now):
    return int(now.timestamp() * 1000)


def _origin(panel):
    return sha256(panel.base_url.encode()).hexdigest()


def _integer(value):
    if type(value) is int:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 19:
        return int(value)
    return None


def _flag(value):
    if type(value) not in (int, str, bool):
        raise TargetIssue(BAD_REMOTE)
    if value in (True, 1, "1"):
        return True
    if value in (False, 0, "0"):
        return False
    raise TargetIssue(BAD_REMOTE)


def _retry_after(exc, now):
    if not isinstance(exc, PanelRateLimited):
        return 0
    value = exc.retry_after
    if _integer(value) is not None:
        return now + min(_integer(value), 31_536_000) * 1000
    try:
        date = parsedate_to_datetime(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        return max(now, _epoch(date))
    except (ValueError, TypeError, OverflowError, IndexError):
        return 0


def _locked(db, operation_id, token):
    op = db.get(PanelOperation, operation_id, options=(defer(PanelOperation.payload),),
                with_for_update=True, populate_existing=True)
    if op is None or op.status != "pending" or op.lease_token != token or op.lease_until * 1000 <= batches.now_ms():
        raise FenceLost()
    return op, db.get(PartnerBanJob, operation_id, populate_existing=True)


def _release(op):
    op.lease_token = None
    op.lease_until = None


def _claim(db):
    now = batches.now_ms()
    available = or_(PanelOperation.lease_until.is_(None), PanelOperation.lease_until * 1000 <= now)
    operation_id = db.scalar(select(PartnerBanJob.operation_id).join(PanelOperation).where(
        PartnerBanJob.state.in_(RUNNING_STATES), PartnerBanJob.ready_at <= now,
        PanelOperation.status == "pending", available,
    ).order_by(PartnerBanJob.ready_at, PartnerBanJob.operation_id).limit(1))
    if operation_id is None:
        operation_id = db.scalar(select(PanelOperation.id).outerjoin(PartnerBanJob).where(
            PartnerBanJob.operation_id.is_(None), PanelOperation.kind == "partner_ban",
            PanelOperation.status == "pending", available,
        ).order_by(PanelOperation.id).limit(1))
    if operation_id is None:
        db.rollback()
        return None
    token = uuid4().hex
    affected = db.execute(update(PanelOperation).where(
        PanelOperation.id == operation_id, PanelOperation.status == "pending", available,
    ).values(lease_token=token, lease_until=(now + LEASE_MS) // 1000)).rowcount
    db.commit()
    return (operation_id, token) if affected == 1 else None


def _target(job, sub, *, state="pending"):
    panel = sub.product.panel
    return PartnerBanTarget(
        operation_id=job.operation_id, subscription_id=sub.id, panel_id=panel.id,
        user_id=sub.v2_user_id, email=panel_email(sub, sub.product),
        origin_key=_origin(panel), destination=recovery_target(panel),
        initial_local_banned=bool(sub.banned), state=state,
    )


def _owned_source(db, job, target):
    source = db.scalar(select(PartnerBanTarget).join(PartnerBanJob).where(
        PartnerBanJob.partner_id == job.partner_id, PartnerBanJob.banned.is_(True),
        PartnerBanJob.state == "completed", PartnerBanJob.operation_id < job.operation_id,
        PartnerBanTarget.subscription_id == target.subscription_id,
        PartnerBanTarget.attributed.is_(True), PartnerBanTarget.acknowledged.is_(True),
        PartnerBanTarget.panel_id == target.panel_id, PartnerBanTarget.user_id == target.user_id,
        PartnerBanTarget.email == target.email, PartnerBanTarget.origin_key == target.origin_key,
        PartnerBanTarget.destination == target.destination,
    ).order_by(PartnerBanTarget.operation_id.desc()).limit(1))
    return source if source and source.email == target.email else None


def _discover(db, job):
    query = select(Subscription).options(joinedload(Subscription.product).joinedload(Product.panel)).where(
        Subscription.partner_id == job.partner_id, Subscription.id > job.cursor,
        Subscription.id <= job.boundary,
    ).order_by(Subscription.id).limit(CHUNK + 1)
    if not job.banned:
        query = query.where(Subscription.blocked_by_partner_ban.is_(True))
    rows = db.scalars(query).all()
    for sub in rows[:CHUNK]:
        state = "unchanged" if job.banned and sub.banned else "pending"
        db.add(_target(job, sub, state=state))
        job.total += 1
        job.unchanged += int(state == "unchanged")
        job.cursor = sub.id
    if len(rows) <= CHUNK:
        job.state = "running"


def _source_for_legacy(db, op, banned):
    if banned:
        return None
    return batches.completed_ban(db, op.partner_id, before=op.id)


def _legacy_row(db, job, op, payload):
    if (not isinstance(payload, dict) or type(payload.get("sub_id")) is not int
            or type(payload.get("done")) is not bool):
        raise TargetIssue(batches.LEGACY_ERROR)
    sub_id = payload["sub_id"]
    if db.get(PartnerBanTarget, (job.operation_id, sub_id)) is not None:
        raise TargetIssue(batches.LEGACY_ERROR)
    sub = db.get(Subscription, sub_id, options=(joinedload(Subscription.product).joinedload(Product.panel),))
    same = (sub is not None and sub.partner_id == job.partner_id and sub.v2_user_id == payload.get("v2_user_id")
            and sub.product.panel_id == payload.get("panel_id")
            and panel_email(sub, sub.product).lower()
            == f"{payload.get('username')}@{payload.get('email_domain')}".lower())
    if not same:
        # Record the legacy ID without copying or admitting untrusted ownership fields.
        return PartnerBanTarget(
            operation_id=job.operation_id, subscription_id=sub_id, panel_id=0, user_id=0,
            email="", origin_key="", destination="", initial_local_banned=False,
            state="attention", last_error=MISMATCH,
        )
    row = _target(job, sub)
    if payload.get("foreign") is True:
        row.state, row.last_error = "attention", MISMATCH
    elif payload["done"]:
        flags_agree = sub.banned == job.banned and sub.blocked_by_partner_ban == job.banned
        row.state, row.last_error = ("unchanged", None) if flags_agree else ("attention", batches.LEGACY_ERROR)
    elif sub.product.panel.updated_at > op.created_at:
        # The old journal saved a panel ID, without its origin. A subsequent
        # configuration change makes the unfinished destination uncertain.
        row.state, row.last_error = "attention", MISMATCH
        row.destination = ""
    return row


def _gate(db, origin_key):
    gate = db.get(PartnerBanPanelGate, origin_key, with_for_update=True, populate_existing=True)
    if gate is None:
        if db.get_bind().dialect.name == "mysql":
            # Different jobs referencing the same origin can race its first use.
            db.execute(mysql_insert(PartnerBanPanelGate).values(
                origin_key=origin_key, lease_until=0, next_request_at=0,
            ).on_duplicate_key_update(origin_key=origin_key))
            return db.get(PartnerBanPanelGate, origin_key, with_for_update=True)
        gate = PartnerBanPanelGate(origin_key=origin_key, lease_until=0, next_request_at=0)
        db.add(gate)
    return gate


def _fresh_panel(db, job, target):
    sub = db.get(Subscription, target.subscription_id, populate_existing=True,
                 options=(joinedload(Subscription.product).joinedload(Product.panel),))
    if (not sub or sub.partner_id != job.partner_id or sub.v2_user_id != target.user_id
            or sub.product.panel_id != target.panel_id or panel_email(sub, sub.product) != target.email
            or recovery_target(sub.product.panel) != target.destination):
        raise TargetIssue(MISMATCH)
    panel = sub.product.panel
    duplicate = db.scalar(select(Subscription.id).join(Product).join(Panel).where(
        Panel.base_url == panel.base_url, Subscription.v2_user_id == target.user_id,
        Subscription.id != target.subscription_id,
    ).limit(1))
    if duplicate is not None:
        raise TargetIssue(MISMATCH)
    if panel.status == "disabled":
        raise TargetIssue(PANEL_DISABLED)
    return panel


def _check_user(data, target, source):
    if _integer(data.get("id")) != target.user_id or not owns_panel_user(data, target.email):
        raise TargetIssue(MISMATCH)
    for privilege in ("is_admin", "is_staff"):
        if privilege in data and _flag(data[privilege]):
            raise TargetIssue(MISMATCH)
    created = data.get("created_at")
    if isinstance(created, (int, str)) and not isinstance(created, bool) and 0 < len(str(created)) <= 40:
        created = str(created)
    else:
        created = None
    expected = source.remote_created_at if source else target.remote_created_at
    if expected is not None and created != expected:
        raise TargetIssue(MISMATCH)
    return _flag(data.get("banned")), created


def _remote_identity(user, created):
    uuid = user.get("uuid")
    uuid = uuid if isinstance(uuid, str) and 0 < len(uuid) <= 64 else None
    values = (_integer(user.get("id")), user["email"].casefold(), created, uuid)
    return sha256(json.dumps(values, separators=(",", ":")).encode()).hexdigest()


def _created_epoch(value):
    epoch = _integer(value)
    if epoch is not None:
        return epoch if epoch > 0 else None
    try:
        parsed = datetime.fromisoformat(value)
        return int(parsed.timestamp()) if parsed.tzinfo else None
    except (TypeError, ValueError, OverflowError):
        return None


def _clear_review(target):
    target.review_ref = target.review_fingerprint = target.review_observed_at = target.review_can_unban = None


def _payload(data, target, banned):
    # user/update requires email/role flags and derives the group from plan_id.
    # Preserve the panel's current plan and inviter. Do not send traffic caps,
    # expiry, counters, balances, or any unrelated mutable customer attributes.
    plan_id = _integer(data.get("plan_id"))
    if not plan_id or plan_id < 0:
        raise TargetIssue(BAD_REMOTE)
    result = dict(id=target.user_id, email=data["email"], plan_id=plan_id,
                  banned=int(banned), is_admin=0, is_staff=0)
    inviter = data.get("invite_user")
    email = inviter.get("email") if isinstance(inviter, dict) else None
    if isinstance(email, str) and email:
        result["invite_user_email"] = email
    elif data.get("invite_user_id") not in (None, 0, "0"):
        raise TargetIssue(BAD_REMOTE)
    return result


def _outcome(db, job, target, state, reason=None, *, ready_at=0):
    if target.state == "retry":
        job.retrying -= 1
    if state == "applied":
        job.applied += 1
    elif state == "unchanged":
        job.unchanged += 1
    elif state == "preserved":
        job.preserved += 1
    elif state == "attention":
        job.attention += 1
    elif state == "retry":
        job.retrying += 1
    target.state, target.ready_at, target.last_error = state, ready_at, reason
    target.updated_at = job.updated_at = utcnow()
    job.last_error = reason or job.last_error


class PartnerBanWorker:
    def __init__(self, gateway_factory=client_for_panel, stop=None, *, interval_ms=None):
        self.gateway_factory = gateway_factory
        self.stop = stop if stop is not None else Event()
        self.gateways = OrderedDict()
        self.legacy_data = None
        self.legacy_source = None
        rate = settings.partner_ban_panel_requests_per_minute
        self.interval_ms = interval_ms if interval_ms is not None else (60_000 + rate - 1) // rate

    def close(self):
        for gateway in self.gateways.values():
            closer = getattr(gateway, "close", None)
            if closer is not None:
                closer()
        self.gateways.clear()

    def _gateway(self, panel, guard):
        key = (recovery_target(panel), panel.admin_email, panel.admin_password_enc)
        gateway = self.gateways.pop(key, None)
        if gateway is None:
            gateway = self.gateway_factory(panel)
        self.gateways[key] = gateway
        if len(self.gateways) > 8:
            _key, old = self.gateways.popitem(last=False)
            closer = getattr(old, "close", None)
            if closer is not None:
                closer()
        gateway.before_request = guard
        return gateway

    def _import(self, db, op, job):
        if self.legacy_data is None or self.legacy_data[0] != op.id:
            self.legacy_data = (op.id, batches._legacy_payload(op))
        data = self.legacy_data[1]
        if not data or not isinstance(data.get("targets"), list):
            op.status, op.last_error = "attention", batches.LEGACY_ERROR
            if job:
                job.state, job.last_error = "attention", batches.LEGACY_ERROR
            return
        if job is None:
            actor_id = data.get("actor_id")
            job = PartnerBanJob(
                operation_id=op.id, partner_id=op.partner_id, banned=data["banned"],
                actor_id=actor_id if type(actor_id) is int else None, state="discovering", legacy=True,
                boundary=len(data["targets"]), source_ban_id=_source_for_legacy(db, op, data["banned"]),
            )
            db.add(job)
            db.flush()
        end = min(job.cursor + CHUNK, job.boundary)
        for payload in data["targets"][job.cursor:end]:
            try:
                target = _legacy_row(db, job, op, payload)
            except TargetIssue:
                op.status, op.last_error = "attention", batches.LEGACY_ERROR
                job.state, job.last_error = "attention", batches.LEGACY_ERROR
                return
            db.add(target)
            db.flush()  # Detect a duplicate even within the same import checkpoint.
            job.total += 1
            job.cursor += 1
            job.unchanged += int(target.state == "unchanged")
            job.attention += int(target.state == "attention")
        if job.cursor == job.boundary:
            self.legacy_data = None
            job.state = "running"

    def _historical_evidence(self, db, job, target, panel):
        """Return the account age bound and whether the historical destination is known."""
        operation_id = job.source_ban_id
        source_job = db.get(PartnerBanJob, operation_id) if operation_id is not None else None
        if operation_id is None or (source_job is not None and not source_job.legacy):
            # An in-flight job can retain a newer source ID from the old selection rule.
            operation_id = batches.completed_ban(db, job.partner_id, before=job.operation_id, historical_only=True)
            source_job = db.get(PartnerBanJob, operation_id) if operation_id is not None else None
        if operation_id is None:
            return None, False
        if self.legacy_source is None or self.legacy_source[0] != operation_id:
            self.legacy_source = (operation_id, None, {})
            if source_job is None or source_job.legacy:
                old = db.get(PanelOperation, operation_id)
                if (old is not None and old.partner_id == job.partner_id and old.kind == "partner_ban"
                        and old.status == "completed" and old.id < job.operation_id):
                    data = batches._legacy_payload(old)
                    if data.get("banned") is True and isinstance(data.get("targets"), list):
                        members = {}
                        for item in data["targets"]:
                            if isinstance(item, dict) and type(item.get("sub_id")) is int:
                                sub_id = item["sub_id"]
                                members[sub_id] = item if sub_id not in members else None
                        self.legacy_source = (operation_id, old.created_at, members)
        _, cutoff, members = self.legacy_source
        if cutoff is None:
            return None, False
        saved = members.get(target.subscription_id)
        if (saved is None or saved.get("done") is not True or saved.get("foreign") not in (False, None)
                or saved.get("panel_id") != target.panel_id or saved.get("v2_user_id") != target.user_id
                or f"{saved.get('username')}@{saved.get('email_domain')}".casefold() != target.email.casefold()):
            raise TargetIssue(MISMATCH)
        subscription_created = db.scalar(select(Subscription.created_at).where(
            Subscription.id == target.subscription_id, Subscription.partner_id == job.partner_id,
        ))
        if subscription_created is None:
            raise TargetIssue(MISMATCH)
        destination_known = panel.updated_at <= cutoff
        account_cutoff = min(cutoff, subscription_created)
        utc_cutoff = account_cutoff if account_cutoff.tzinfo is not None else account_cutoff.replace(tzinfo=timezone.utc)
        return int(utc_cutoff.timestamp()), destination_known

    def _reserve_request(self, db, operation_id, token, origin_key):
        while not self.stop.is_set():
            op, job = _locked(db, operation_id, token)
            gate = _gate(db, origin_key)
            now = batches.now_ms()
            if gate.lease_token != token or gate.lease_until <= now:
                raise FenceLost()
            delay = gate.next_request_at - now
            if delay <= 0:
                gate.next_request_at = now + self.interval_ms
                gate.lease_until = now + LEASE_MS
                job.requests += 1
                op.lease_until = (now + LEASE_MS) // 1000
                db.commit()
                return
            db.rollback()
            if delay > 2500:
                break
            self.stop.wait(delay / 1000)
        raise Paused()

    def _intent(self, db, operation_id, token, sub_id, remote_created_at, remote_banned, *, acknowledged):
        _op, _job = _locked(db, operation_id, token)
        target = db.get(PartnerBanTarget, (operation_id, sub_id))
        target.remote_created_at = remote_created_at
        if target.initial_remote_banned is None:
            target.initial_remote_banned = remote_banned
        target.sent = True
        target.acknowledged = acknowledged
        db.commit()

    def _perform(self, db, op_id, token, job, target, panel, source, *, cutoff, destination_known, action):
        origin_key = target.origin_key
        gate = _gate(db, origin_key)
        now = batches.now_ms()
        if (gate.lease_until > now and gate.lease_token != token) or gate.next_request_at > now:
            job.ready_at = max(now + 10, gate.lease_until, gate.next_request_at)
            # Another panel may have runnable targets. Do not sleep the entire job.
            job.ready_at = min(job.ready_at, now + 250)
            return None
        gate.lease_token, gate.lease_until = token, now + LEASE_MS
        target.attempts += 1
        db.expunge(panel)
        db.expunge(target)
        if source is not None:
            db.expunge(source)
        banned, legacy = job.banned, job.legacy
        db.commit()
        logger.debug("partner ban job=%s target=%s attempt=%s", op_id, target.subscription_id, target.attempts)
        gateway = self._gateway(panel, lambda: self._reserve_request(db, op_id, token, origin_key))
        try:
            user = gateway.get_user_info(target.user_id)
        except PanelUserNotFound as exc:
            raise TargetIssue(REMOTE_GONE) from exc
        remote, created = _check_user(user, target, source)
        fingerprint = _remote_identity(user, created)
        remote_epoch = _created_epoch(created) if cutoff is not None else None
        if remote_epoch is not None and remote_epoch > cutoff:
            raise TargetIssue(MISMATCH)
        if cutoff is not None and not destination_known:
            # A healthy matching account on the current panel can safely stay
            # banned. Its state cannot authorize a historical upstream write.
            if not remote or remote_epoch is None:
                raise TargetIssue(HISTORICAL_DESTINATION)
            if action != "keep":
                raise ReviewRequired(fingerprint, reason=HISTORICAL_DESTINATION)
        if action is not None:
            if (fingerprint != target.review_fingerprint or (not remote and (action == "keep" or not target.sent))
                    or (action == "unban" and (banned or cutoff is None or remote_epoch is None))):
                raise TargetIssue(batches.REVIEW_CHANGED)
            if action == "keep":
                return "preserved", True
        if remote == banned:
            if banned and (target.sent or legacy) and not target.acknowledged:
                raise ReviewRequired(fingerprint)
            return "applied" if target.acknowledged else "unchanged", True
        if target.acknowledged:
            # A previously confirmed change has since been overridden upstream.
            if remote and not banned:
                raise ReviewRequired(fingerprint)
            raise TargetIssue(AMBIGUOUS)
        if not banned and source is None and action != "unban":
            raise ReviewRequired(fingerprint, can_unban=cutoff is not None and remote_epoch is not None)
        body = _payload(user, target, banned)
        # Persist the fact a send may happen, then authorize every actual HTTP
        # request using the fenced gate. An uncertain reply always forces a read.
        self._intent(db, op_id, token, target.subscription_id, created, remote, acknowledged=False)
        gateway.update_user(body)
        self._intent(db, op_id, token, target.subscription_id, created, remote, acknowledged=True)
        return "applied", banned

    def _dispatch(self, db, op, job, token, target):
        op_id, sub_id, partner_id = op.id, target.subscription_id, job.partner_id
        decision_ref = target.review_ref
        decision = db.get(PartnerBanDecision, (op_id, sub_id, decision_ref)) if decision_ref else None
        action = decision.action if decision is not None and decision.outcome is None else None
        observation = None
        next_attempt = 0
        try:
            panel = _fresh_panel(db, job, target)
            source = None if job.banned else _owned_source(db, job, target)
            cutoff, destination_known = None, False
            if not job.banned and source is None:
                cutoff, destination_known = self._historical_evidence(db, job, target, panel)
            result = self._perform(db, op_id, token, job, target, panel, source,
                                   cutoff=cutoff, destination_known=destination_known, action=action)
            if result is None:
                return job, op
            state, remote_holds = result
            reason = None
        except ReviewRequired as exc:
            state, reason, remote_holds = "attention", str(exc), False
            observation = exc
        except TargetIssue as exc:
            state, reason, remote_holds = "attention", str(exc), False
        except PanelCredentialsRejected:
            state, reason, remote_holds = "attention", "پنل اطلاعات ورود مدیر را رد کرد", False
        except Paused:
            state, reason, remote_holds = None, None, False
        except FenceLost:
            raise
        except Exception as exc:
            # A DB exception is retried by the supervisor loop rather than
            # represented as a failed remote call. The intent stays durable.
            from sqlalchemy.exc import SQLAlchemyError

            if isinstance(exc, SQLAlchemyError):
                raise
            now = batches.now_ms()
            next_attempt = max(now + int(min(300, 2 ** target.attempts) * random.uniform(1, 1.25) * 1000),
                               _retry_after(exc, now))
            reason = ("پنل درخواست‌ها را موقتاً محدود کرده است" if isinstance(exc, PanelRateLimited) else PANEL_ERROR)
            state = "retry" if target.attempts < MAX_ATTEMPTS else "attention"
            remote_holds = False
            logger.warning("partner ban job=%s target=%s attempt=%s result=%s error=%s",
                           op_id, sub_id, target.attempts, state, type(exc).__name__)
        db.rollback()
        lock_partner_row(db, partner_id, allow_banned=True)
        op, job = _locked(db, op_id, token)
        target = db.get(PartnerBanTarget, (op_id, sub_id), populate_existing=True)
        gate = _gate(db, target.origin_key) if target.origin_key else None
        if gate is not None and gate.lease_token == token:
            gate.lease_token, gate.lease_until = None, 0
            if reason == "پنل درخواست‌ها را موقتاً محدود کرده است":
                gate.next_request_at = max(gate.next_request_at, next_attempt)
            else:
                job.ready_at = gate.next_request_at
        if state is None:
            target.attempts = max(target.attempts - 1, 0)
            return job, op
        if state in ("applied", "unchanged", "preserved"):
            try:
                _fresh_panel(db, job, target)
            except TargetIssue as exc:
                state, reason = "attention", str(exc)
            else:
                sub = db.get(Subscription, target.subscription_id)
                if target.initial_remote_banned is None:
                    target.initial_remote_banned = state == "preserved" or job.banned
                sub.banned = job.banned or state == "preserved"
                sub.blocked_by_partner_ban = bool(state != "preserved" and job.banned and target.acknowledged)
                sub.updated_at = utcnow()
                target.attributed = bool(job.banned and target.acknowledged and remote_holds)
        if action is not None and state != "retry":
            decision = db.get(PartnerBanDecision, (op_id, sub_id, decision_ref))
            decision.outcome = "invalidated" if state == "attention" else state
            decision.settled_at = utcnow()
            _clear_review(target)
        if observation is not None:
            if target.initial_remote_banned is None:
                target.initial_remote_banned = True
            target.review_ref = uuid4().hex
            target.review_fingerprint = observation.fingerprint
            target.review_observed_at = utcnow()
            target.review_can_unban = observation.can_unban
        _outcome(db, job, target, state, reason, ready_at=next_attempt if state == "retry" else 0)
        return job, op

    def step(self, db):
        claim = _claim(db)
        if claim is None:
            return False
        operation_id, token = claim
        try:
            op, job = _locked(db, operation_id, token)
            if job is None or job.state == "discovering" and job.legacy:
                self._import(db, op, job)
            elif job.state == "discovering":
                _discover(db, job)
                job.updated_at = utcnow()
            else:
                pending_count = job.total - job.applied - job.unchanged - job.preserved - job.attention
                if pending_count == 0:
                    partner_id = job.partner_id
                    # Preserve the owner → operation lock ordering of API mutations.
                    db.rollback()
                    lock_partner_row(db, partner_id, allow_banned=True)
                    op, job = _locked(db, operation_id, token)
                    if job.attention:
                        job.state = op.status = "attention"
                        op.last_error = job.last_error
                    else:
                        job.state = op.status = "completed"
                        job.last_error = op.last_error = None
                        logger.info("partner ban job=%s direction=%s total=%s applied=%s unchanged=%s requests=%s",
                                    op.id, "ban" if job.banned else "unban", job.total, job.applied,
                                    job.unchanged, job.requests)
                    job.updated_at = utcnow()
                else:
                    now = batches.now_ms()
                    due = (PartnerBanTarget.operation_id == operation_id, PartnerBanTarget.state.in_(MUTABLE_STATES))
                    target = db.scalar(select(PartnerBanTarget).outerjoin(
                        PartnerBanPanelGate, PartnerBanTarget.origin_key == PartnerBanPanelGate.origin_key,
                    ).where(*due, PartnerBanTarget.ready_at <= now,
                            or_(PartnerBanPanelGate.origin_key.is_(None),
                                (PartnerBanPanelGate.lease_until <= now) & (PartnerBanPanelGate.next_request_at <= now)))
                        .order_by(PartnerBanTarget.ready_at, PartnerBanTarget.subscription_id).limit(1))
                    if target is None:
                        gate_due = case(
                            (PartnerBanPanelGate.lease_until > PartnerBanPanelGate.next_request_at,
                             PartnerBanPanelGate.lease_until),
                            else_=PartnerBanPanelGate.next_request_at,
                        )
                        ready = case((gate_due > PartnerBanTarget.ready_at, gate_due),
                                     else_=PartnerBanTarget.ready_at)
                        first_due = db.scalar(select(func.min(ready)).outerjoin(
                            PartnerBanPanelGate, PartnerBanTarget.origin_key == PartnerBanPanelGate.origin_key,
                        ).where(*due))
                        job.state, job.ready_at = "retry_wait", max(now + 50, first_due or now)
                    else:
                        job.state, job.ready_at = "running", 0
                        job, op = self._dispatch(db, op, job, token, target)
            _release(op)
            db.commit()
        except FenceLost:
            db.rollback()
        return True
