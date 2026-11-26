from contextlib import closing
import sqlite3

from sqlalchemy import event, select, text

from app.api import admin as admin_routes
from app.core.database import make_engine
from app.core.errors import AppError
from app.models import Panel
from test_security import bearer, security_api


def test_open_select_does_not_reserve_sqlite_writer(tmp_path):
    path = tmp_path / "transactions.db"
    engine = make_engine(f"sqlite:///{path.as_posix()}")
    try:
        with engine.connect() as held, engine.connect() as peer:
            assert held.scalar(text("SELECT 1")) == 1
            assert peer.scalar(text("SELECT 1")) == 1
            with closing(sqlite3.connect(path, timeout=0)) as writer:
                writer.execute("BEGIN IMMEDIATE")
    finally:
        engine.dispose()


def test_sqlite_get_uses_writer_for_auth_and_for_persisted_panel_status(security_api, monkeypatch):
    client, sessions, ids = security_api
    headers = bearer("admin", ids["admin"])
    with sessions() as db:
        panel_id = db.scalar(select(Panel.id))

    def unavailable_panel(_panel):
        raise AppError("پنل در دسترس نیست", 503)

    monkeypatch.setattr(admin_routes, "client_for_panel", unavailable_panel)
    transactions = []
    engine = sessions.kw["bind"]

    def record_begin(_conn, _cursor, statement, _parameters, _context, _many):
        if statement in {"BEGIN", "BEGIN IMMEDIATE"}:
            transactions.append(statement)

    event.listen(engine, "before_cursor_execute", record_begin)
    try:
        assert client.get("/api/admin/reports", headers=headers).status_code == 200
        assert transactions == ["BEGIN IMMEDIATE", "BEGIN"]

        transactions.clear()
        assert client.get(f"/api/admin/panels/{panel_id}/plans", headers=headers).status_code == 503
        assert transactions == ["BEGIN IMMEDIATE", "BEGIN IMMEDIATE", "BEGIN IMMEDIATE"]
    finally:
        event.remove(engine, "before_cursor_execute", record_begin)
    with sessions() as db:
        assert db.get(Panel, panel_id).status == "error"
