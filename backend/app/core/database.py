from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import settings
from app.core.db_types import MYSQL_TABLE_OPTIONS


class Base(DeclarativeBase):
    __table_args__ = MYSQL_TABLE_OPTIONS


def make_engine(url: str | None = None, *, sqlite_write: bool = False) -> Engine:
    """Select a writer explicitly when SQLite work can change stored state."""
    database_url = url or settings.database_url
    if database_url.startswith("sqlite"):
        engine = create_engine(
            database_url,
            connect_args={"check_same_thread": False, "timeout": 30},
            execution_options={"sqlite_write": sqlite_write},
            hide_parameters=True,
        )

        @event.listens_for(engine, "connect")
        def _sqlite_connect(dbapi_connection, _connection_record):
            # SQLAlchemy emits BEGIN so reads, DDL and savepoints participate
            # in transactions even with sqlite3's legacy transaction mode.
            dbapi_connection.isolation_level = None
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        @event.listens_for(engine, "begin")
        def _sqlite_begin(connection):
            if connection.get_execution_options()["sqlite_write"]:
                # Reserve the writer before reading balances or operation state.
                connection.exec_driver_sql("BEGIN IMMEDIATE")
            else:
                connection.exec_driver_sql("BEGIN")

        return engine
    parsed = make_url(database_url)
    if parsed.get_backend_name() == "mysql":
        if parsed.drivername != "mysql+pymysql":
            raise ValueError("MySQL requires the mysql+pymysql driver")
        parsed = parsed.update_query_dict({"charset": "utf8mb4"})
        engine = create_engine(parsed, pool_pre_ping=True, isolation_level="READ COMMITTED",
                               hide_parameters=True)

        @event.listens_for(engine, "connect")
        def _mysql_connect(dbapi_connection, _connection_record):
            cursor = dbapi_connection.cursor()
            try:
                cursor.execute("SET SESSION time_zone = '+00:00'")
                cursor.execute("SET SESSION collation_connection = 'utf8mb4_0900_bin'")
                # Preserve other server modes, while prohibiting silent truncation.
                cursor.execute("SET SESSION sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'STRICT_TRANS_TABLES')")
            finally:
                cursor.close()

        return engine
    return create_engine(database_url, pool_pre_ping=True, hide_parameters=True)


engine = make_engine()
write_engine = engine.execution_options(sqlite_write=True) if engine.dialect.name == "sqlite" else engine
SessionLocal = sessionmaker(bind=write_engine, autoflush=False, expire_on_commit=False)


def use_sqlite_read_transaction(db: Session) -> bool:
    """Use a deferred transaction after the session's write work has committed."""
    bind = db.bind
    if not isinstance(bind, Engine) or bind.dialect.name != "sqlite":
        return False
    if bind is write_engine:
        db.bind = engine
    elif bind.get_execution_options().get("sqlite_write"):
        db.bind = bind.execution_options(sqlite_write=False)
    return True
