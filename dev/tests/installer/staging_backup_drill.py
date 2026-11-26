"""Run project backup and interactive restore against disposable SQLite/MySQL.

For MySQL the isolated harness provisions an original server listening on
loopback with private maintenance credentials. No MySQL service is changed.
"""

import datetime
from decimal import Decimal
from contextlib import closing
import argparse
import hashlib
import json
import os
from pathlib import Path
import pty
import re
import select
import sqlite3
import subprocess
import sys
import time

from alembic import command
from sqlalchemy import MetaData, insert, inspect, text

from app.core.config import settings
from app.core.database import make_engine
from test_mysql_compatibility import migration_config
from test_next_upgrade import legacy_seed


REPO = Path(__file__).resolve().parents[3]
KNOWN_REVISION = "0009_account_notices"
SNAPSHOT_QUERIES = {
    "revision": "SELECT version_num FROM alembic_version",
    "partners": "SELECT id, username, balance_toman, banned FROM partners ORDER BY id",
    "products": "SELECT id, plan_id, email_domain, price_per_gb, price_per_day, active FROM products ORDER BY id",
    "credits": "SELECT partner_id, product_id, credit_gb, credit_days FROM partner_product_credits ORDER BY id",
    "subscriptions": "SELECT id, partner_id, product_id, v2_user_id, email_domain, plan_id "
                     "FROM subscriptions ORDER BY id",
    "operations": "SELECT id, partner_id, product_id, subscription_id, kind, status, payload, "
                  "lease_until FROM panel_operations ORDER BY id",
    "ledger": "SELECT id, partner_id, product_id, subscription_id, asset, amount, reason "
              "FROM wallet_ledgers ORDER BY id",
}


def create_install(root: Path, database_url: str):
    for relative in ("config", "data", "backend"):
        (root / relative).mkdir(parents=True, exist_ok=True)
    env = root / "config/api.env"
    env.write_text(f"DATABASE_URL={database_url}\n")
    env.chmod(0o600)
    venv_bin = Path(sys.executable).parent
    (root / "backend/.venv").symlink_to(venv_bin.parent, target_is_directory=True)
    return {**os.environ, "PP_ROOT": str(root)}


def seed_migrated_database(url: str):
    settings.database_url = url
    engine = make_engine(url)
    try:
        assert not inspect(engine).get_table_names(), "The fixture database must be empty."
    finally:
        engine.dispose()
    command.upgrade(migration_config(), "0005_security_state")
    engine = make_engine(url)
    legacy_seed(engine, with_history=True)
    metadata = MetaData()
    metadata.reflect(bind=engine)
    now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    with engine.begin() as connection:
        connection.execute(insert(metadata.tables["panel_operations"]).values(
            partner_id=1, product_id=1, subscription_id=2, username="fixture_11",
            kind="decrease", status="attention", payload='{"prior_unknown":true}',
            lease_until=2000000010, created_at=now, updated_at=now,
        ))
    engine.dispose()
    command.upgrade(migration_config(), "head")
    engine = make_engine(url)
    with engine.begin() as connection:
        connection.execute(text("UPDATE products SET email_domain='new.example.test' WHERE id=1"))
        connection.execute(text("UPDATE subscriptions SET note=:note WHERE id=1"),
                           {"note": "Training checklist: CREATE DATABASE is a SQL term."})
    engine.dispose()


def db_state(url: str):
    engine = make_engine(url)
    try:
        with engine.connect() as connection:
            return {name: [tuple(row) for row in connection.execute(text(statement))]
                    for name, statement in SNAPSHOT_QUERIES.items()}
    finally:
        engine.dispose()


def table_hashes(url: str):
    engine = make_engine(url)
    try:
        with engine.connect() as connection:
            hashes = {}
            for table in inspect(connection).get_table_names():
                assert re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", table)
                rows = connection.exec_driver_sql(f"SELECT * FROM `{table}`")
                encoded = sorted(json.dumps(tuple(row), default=str, ensure_ascii=False) for row in rows)
                hashes[table] = hashlib.sha256("\n".join(encoded).encode()).hexdigest()
            return hashes
    finally:
        engine.dispose()


def verify_synthetic_state(snapshot):
    assert snapshot["revision"] == [(KNOWN_REVISION,)]
    assert [(row[2], bool(row[3])) for row in snapshot["partners"]] == [(70000, False), (0, True)]
    assert [(Decimal(str(row[2])), row[3]) for row in snapshot["credits"]] == [(Decimal("1.234567"), 5), (0, 0)]
    assert [(row[3], row[4], row[5]) for row in snapshot["subscriptions"]] == [
        (10, "old.example.test", 7), (11, None, None),
    ]
    assert [(row[5], json.loads(row[6]), row[7]) for row in snapshot["operations"]] == [
        ("pending", {"fixture_preserve": True}, None), ("attention", {"prior_unknown": True}, 2000000010),
    ]
    assert len(snapshot["ledger"]) == 1 and Decimal(str(snapshot["ledger"][0][5])) == 70000


def run_pty(command_line, prompt_answers, env, root):
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(root)
        os.execvpe(command_line[0], command_line, env)
    pending = bytearray()
    all_output = bytearray()
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        ready, _, _ = select.select([fd], [], [], 1)
        if not ready:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        pending.extend(chunk)
        all_output.extend(chunk)
        if prompt_answers and prompt_answers[0][0].encode() in pending:
            os.write(fd, prompt_answers.pop(0)[1].encode() + b"\n")
            pending.clear()
    else:
        os.kill(pid, 9)
    os.close(fd)
    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status), all_output.decode(errors="replace").replace("\r", "")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=("sqlite", "mysql"))
    parser.add_argument("root", type=Path)
    args = parser.parse_args()
    root = args.root.resolve()
    root.mkdir(mode=0o700)
    script = REPO / "scripts/backup.sh"
    if args.kind == "sqlite":
        database_file = root / "data/partnerconsole.db"
        url = f"sqlite:///{database_file}"
    else:
        url = os.environ["PC_STAGING_BACKUP_MYSQL_URL"]
        if not re.fullmatch(r"mysql\+pymysql://partnerconsole:[0-9a-f]+@127\.0\.0\.1:3306/partnerconsole\?charset=utf8mb4", url):
            raise SystemExit("Expected an isolated loopback MySQL schema.")
        assert os.environ.get("PC_STAGING_MYSQL_BACKUP_APPROVED") == "isolated-fixture-only"
    env = create_install(root, url)
    seed_migrated_database(url)
    before = db_state(url)
    verify_synthetic_state(before)

    wal = None
    if args.kind == "sqlite":
        # The separate SQLite connection stands in for an old committed WAL,
        # while the application remains stopped. SQLite's Backup API must
        # include these pages in the standalone snapshot.
        wal = sqlite3.connect(database_file)
        assert wal.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        wal.execute("UPDATE partners SET balance_toman=71000 WHERE id=1")
        wal.execute("UPDATE wallet_ledgers SET amount=71000 WHERE id=1")
        wal.commit()
        assert Path(f"{database_file}-wal").stat().st_size > 0
        before = db_state(url)
    before_tables = table_hashes(url)

    def action(kind):
        proc = subprocess.run(["bash", str(script), kind], env=env, cwd=root,
                              text=True, capture_output=True, timeout=25)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        return proc.stdout

    print(action("create").strip())
    selected, = (root / "backups").glob("*.db" if wal else "*.sql")
    assert selected.stat().st_mode & 0o777 == 0o600
    checksum, *_ = Path(f"{selected}.sha256").read_text().splitlines()
    assert hashlib.sha256(selected.read_bytes()).hexdigest() == checksum
    print("Checksum verified:", checksum)
    if wal:
        with closing(sqlite3.connect(f"{selected.as_uri()}?mode=ro&immutable=1", uri=True)) as copy:
            assert copy.execute("SELECT balance_toman FROM partners WHERE id=1").fetchone()[0] == 71000
        wal.close()

    engine = make_engine(url)
    with engine.begin() as connection:
        connection.execute(text("UPDATE partners SET balance_toman=999999 WHERE id=1"))
        connection.execute(text("UPDATE partner_product_credits SET credit_days=17 WHERE id=1"))
    engine.dispose()
    changed = db_state(url)
    assert changed != before

    response_command = ["bash", str(script), "restore"]
    if args.kind == "mysql":
        # The production Bash function uses a Unix socket, unavailable in this
        # sandbox. Only the maintenance client transport changes. Creation,
        # full trial import, scoped grants, and actual import are the original
        # project functions using the real mysql and mysqldump binaries.
        response_command = [
            "bash", "-c", 'set -euo pipefail; PP_BACKUP_LIBRARY=1; source "$1"; '
            'pp_backup_root_mysql() { mysql --defaults-file="$PC_STAGING_MYSQL_MAINT_CNF" --protocol=TCP "$@"; }; '
            'pp_backup_restore', "isolated-maintenance", str(script),
        ]

    def restore(candidate, confirm=True):
        files = [line.split()[0] for line in action("list").splitlines()[1:]]
        index = files.index(candidate.name) + 1
        pairs = [("Backup number from the top, starting at 1: ", str(index))]
        if confirm:
            pairs.append(("Type restore partnerconsole to replace the database: ", "restore partnerconsole"))
        return run_pty(response_command, pairs, env, root)

    def candidate_file(basename, content, *, checksum_ok=True):
        candidate = root / "backups" / basename
        candidate.write_bytes(content)
        candidate.chmod(0o600)
        sidecar = Path(f"{candidate}.sha256")
        sidecar.write_text((hashlib.sha256(content).hexdigest() if checksum_ok else "f" * 64) + "\n")
        sidecar.chmod(0o600)
        return candidate

    fake = candidate_file("partnerconsole-20000101T000000Z" + selected.suffix, selected.read_bytes(),
                          checksum_ok=False)
    rc, output = restore(fake, confirm=False)
    assert rc != 0 and "The checksum does not match" in output and db_state(url) == changed
    print("Refused incorrect checksum; configured database unchanged.")
    if args.kind == "sqlite":
        fake = candidate_file("partnerconsole-20000102T000000Z.db", b"not a SQLite database")
        rc, output = restore(fake)
        assert rc != 0 and "was not replaced" in output and db_state(url) == changed, output
        print("Rejected corrupt checksummed SQLite; configured database unchanged.")
    else:
        fake = candidate_file("partnerconsole-20000102T000000Z.sql",
                              selected.read_bytes() + b"\nINSERT INTO missing_restore_table VALUES (1);\n")
        rc, output = restore(fake)
        assert rc != 0 and "The trial import failed" in output and db_state(url) == changed, output
        print("Failed MySQL trial import left configured database unchanged.")

    rc, output = restore(selected)
    assert rc == 0 and "Restore finished." in output, output
    after = db_state(url)
    assert before == after
    assert table_hashes(url) == before_tables
    protective = [p for p in (root / "backups").glob(f"partnerconsole-20[1-9]*{selected.suffix}") if p != selected]
    assert protective
    if args.kind == "sqlite":
        def recovered_mutation(path):
            with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro&immutable=1", uri=True)) as copy:
                return copy.execute("SELECT balance_toman FROM partners WHERE id=1").fetchone()[0] == 999999
        assert any(recovered_mutation(path) for path in protective)
        withheld = database_file.with_suffix(".withheld")
        database_file.rename(withheld)
        try:
            rc, output = restore(selected, confirm=False)
            assert rc != 0 and "protective backup failed" in output and not database_file.exists(), output
            print("Restore stopped before confirmation when the protective backup failed.")
        finally:
            withheld.rename(database_file)
    else:
        assert any(b"999999" in p.read_bytes() for p in protective)
    print("Restored identical revision, balances, blocked account, credits, old identities, pending/attention, lease and ledger.")
    print("Retained protective backup with post-backup balance; interactive restore completed.")
    print("Restored fixture row counts:", {key: len(rows) for key, rows in after.items()})
    print(f"Identical row-content hashes across all {len(before_tables)} tables.")


if __name__ == "__main__":
    main()
