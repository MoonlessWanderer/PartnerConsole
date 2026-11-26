"""Populate an isolated database using the actual b78 service and Alembic chain."""

import json
import os
import sys
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

import httpx
from alembic import command
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.core.database import make_engine
from app.core.errors import AppError
from app.models import PanelOperation, PartnerProductCredit, Subscription, WalletLedger
from app.services.partner_ban import perform_partner_ban
from app.services.subscriptions import Actor, create_subscription
from test_billing import NOW, PanelSim, gateway, jalali, seed
from test_mysql_compatibility import migration_config


def main():
    method, output = sys.argv[1:]
    raw = os.environ["DATABASE_URL"]
    url = make_url(raw)
    if url.get_backend_name() == "mysql":
        assert url.host == "127.0.0.1" and url.database.startswith("partnerpanel_test_")
        assert os.environ["PARTNERPANEL_MYSQL_TEST_ALLOW_SCHEMA_WRITES"] == "isolated-schema-approved"
    else:
        assert url.get_backend_name() == "sqlite"
        assert Path(url.database).resolve().parent == Path(os.environ["LEGACY_RUN_DIR"]).resolve()
    command.upgrade(migration_config(), "head")
    engine = make_engine(raw, sqlite_write=True)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    sim = PanelSim()
    ids = []
    try:
        with sessions() as db, gateway(sim) as client:
            revision = db.scalar(text("SELECT version_num FROM alembic_version"))
            assert revision == "0009_account_notices"
            partner, product = seed(db, credit_gb=Decimal("4.123456"), credit_days=11)
            for index in range(4):
                sub, _, _ = create_subscription(
                    db, partner_id=partner.id, product_id=product.id, username=f"legacy_exact_{index}",
                    traffic_cap_gb=5, end_date=jalali(date(2026, 6, 20)), note=None,
                    actor=Actor("partner", partner.id), gateway=client, now=NOW,
                )
                ids.append(sub.id)
                sim.users[sub.v2_user_id].update(
                    created_at=int(datetime.now(timezone.utc).timestamp()) - 10,
                    uuid=f"isolated-fixture-{index}",
                )
            # The second ban is independent upstream and the fourth is already
            # known locally. The old code cannot distinguish the second one.
            sim.users[2]["banned"] = sim.users[4]["banned"] = 1
            db.get(Subscription, ids[3]).banned = True
            db.commit()

            def run(banned, fail):
                original = sim.handler

                def interrupted(request):
                    if request.url.path.endswith("/user/getUserInfoById") and request.url.params.get("id") == "2":
                        return httpx.Response(503, json={"message": "intentional local fixture interruption"})
                    return original(request)

                if fail:
                    sim.handler = interrupted
                try:
                    perform_partner_ban(db, partner_id=partner.id, banned=banned, actor=Actor("admin", 1),
                                        gateway_factory=lambda _: gateway(sim))
                    assert not fail
                except AppError as exc:
                    assert fail and exc.status_code == 503
                    db.rollback()
                finally:
                    sim.handler = original

            run(True, method == "pending_ban")
            if method == "pending_unban":
                run(False, True)
            journal = db.scalars(select(PanelOperation).where(PanelOperation.kind == "partner_ban")
                                 .order_by(PanelOperation.id)).all()
            ledger = db.scalars(select(WalletLedger).order_by(WalletLedger.id)).all()
            credits = db.scalars(select(PartnerProductCredit).order_by(PartnerProductCredit.id)).all()
            evidence = {"old_revision": revision, "owner": partner.id, "ids": ids, "users": sim.users,
                        "old_jobs": {op.id: {"status": op.status, "payload": op.payload} for op in journal},
                        "wallet": partner.balance_toman,
                        "ledger": [[row.id, row.partner_id, row.asset, str(row.amount), row.reason,
                                    row.product_id, row.subscription_id, row.actor_type, row.actor_id] for row in ledger],
                        "credits": [[row.id, row.partner_id, row.product_id, str(row.credit_gb), row.credit_days]
                                    for row in credits]}
            Path(output).write_text(json.dumps(evidence), encoding="utf-8")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
