"""Run the persistent partner blocking worker under a process supervisor."""

from argparse import ArgumentParser
import logging
from os import getpid
from pathlib import Path
import signal
from tempfile import NamedTemporaryFile
from threading import Event

from app.core.config import settings
from app.core.database import SessionLocal
from app.services.bootstrap import require_database_ready
from app.services.partner_ban_worker import PartnerBanWorker


def publish_readiness(path: Path) -> None:
    # Linux start ticks distinguish a stale marker from a reused PID.
    identity = Path("/proc/self/stat").read_text().rsplit(")", 1)[1].split()
    with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as record:
        temporary = Path(record.name)
        try:
            record.write(f"pid={getpid()}\nstarttime={identity[19]}\n")
            record.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def main(ready_file: Path | None = None):
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logger = logging.getLogger("partner.ban")
    settings.validate_security()
    require_database_ready()
    stop = Event()

    def request_stop(_signum, _frame):
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    worker = PartnerBanWorker(stop=stop)
    ready = False
    try:
        while not stop.is_set():
            try:
                with SessionLocal() as db:
                    advanced = worker.step(db)
            except Exception as exc:
                if ready_file is not None and ready:
                    ready_file.unlink(missing_ok=True)
                ready = False
                logger.error("partner ban worker checkpoint failed (%s)", type(exc).__name__)
                stop.wait(1)
                continue
            if not ready and not stop.is_set():
                if ready_file is not None:
                    publish_readiness(ready_file)
                logger.info("partner ban worker ready")
                ready = True
            if not advanced:
                stop.wait(0.5)
    finally:
        try:
            if ready_file is not None and ready:
                ready_file.unlink(missing_ok=True)
        finally:
            worker.close()


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--ready-file", type=Path)
    main(parser.parse_args().ready_file)
