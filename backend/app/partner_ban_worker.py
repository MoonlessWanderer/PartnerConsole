"""Run the persistent partner blocking worker under a process supervisor."""

import logging
import signal
from threading import Event

from app.core.config import settings
from app.core.database import SessionLocal
from app.services.bootstrap import require_database_ready
from app.services.partner_ban_worker import PartnerBanWorker


def main():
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
    logger.info("partner ban worker ready")
    try:
        while not stop.is_set():
            try:
                with SessionLocal() as db:
                    if not worker.step(db):
                        stop.wait(0.5)
            except Exception as exc:
                logger.error("partner ban worker checkpoint failed (%s)", type(exc).__name__)
                stop.wait(1)
    finally:
        worker.close()


if __name__ == "__main__":
    main()
