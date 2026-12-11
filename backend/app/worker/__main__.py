"""Entrypoint for `python -m app.worker` (stub until M6 jobs are added)."""

import logging
import signal
import threading
from types import FrameType

from app.core.config import get_config

logger = logging.getLogger(__name__)


def main() -> None:
    """Start the worker loop and exit cleanly on SIGTERM or SIGINT."""
    config = get_config()
    logging.basicConfig(
        level=getattr(logging, config.LOG_LEVEL.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )

    stop_event = threading.Event()

    def _handle_signal(_signum: int, _frame: FrameType | None) -> None:
        stop_event.set()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    logger.info("worker started")
    while not stop_event.is_set():
        stop_event.wait(timeout=1.0)


if __name__ == "__main__":
    main()
